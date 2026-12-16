import { sha256Hex } from "../../platform/configuration-crypto";
import type { ConfigurationV1 } from "./snapshot";
import { planBindings, type PortableCredential } from "./credentials";

/** A preview flag names a consequence that can affect where data is sent. */
export type ReplacementFlag =
  | "custom_endpoint"
  | "loopback_endpoint"
  | "automatic_sending"
  | "enabled_service"
  | "credential_change"
  | "document_upload";

export interface SectionChangeCounts {
  added: number;
  changed: number;
  removed: number;
}

export interface ReplacementCounts {
  general: SectionChangeCounts;
  models: SectionChangeCounts;
  presets: SectionChangeCounts;
  channels: SectionChangeCounts;
  translation: SectionChangeCounts;
}

export interface ReplacementPreview {
  counts: ReplacementCounts;
  /** Incoming credentials that need a new local binding after separate consent. */
  pendingCredentials: number;
  /** Local-only values the replacement leaves untouched (caller-supplied count). */
  localExclusions: number;
  flags: ReplacementFlag[];
  /** Binds an approval to this proposal and this baseline; never contains secrets. */
  digest: string;
}

export type ReplacementPreviewErrorCode = "duplicate_id" | "pending_restore" | "invalid_baseline";

export class ReplacementPreviewError extends Error {
  readonly code: ReplacementPreviewErrorCode;

  constructor(code: ReplacementPreviewErrorCode) {
    super(code);
    this.name = "ReplacementPreviewError";
    this.code = code;
  }
}

export interface PreviewReplacementOptions {
  current: ConfigurationV1;
  next: ConfigurationV1;
  credentials?: readonly PortableCredential[];
  /** True when the startup journal already has another pending replacement. */
  pendingRestore?: boolean;
  /** Local-only values a caller knows its replacement keeps untouched. */
  localExclusions?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function same(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function emptyCounts(): SectionChangeCounts {
  return { added: 0, changed: 0, removed: 0 };
}

function addCounts(target: SectionChangeCounts, source: SectionChangeCounts): void {
  target.added += source.added;
  target.changed += source.changed;
  target.removed += source.removed;
}

function flatCounts(
  previous: Record<string, unknown>,
  next: Record<string, unknown>,
): SectionChangeCounts {
  const counts = emptyCounts();
  const keys = new Set([...Object.keys(previous), ...Object.keys(next)]);
  for (const key of keys) {
    const had = Object.prototype.hasOwnProperty.call(previous, key);
    const has = Object.prototype.hasOwnProperty.call(next, key);
    if (had && has) {
      if (!same(previous[key], next[key])) counts.changed += 1;
    } else if (has) counts.added += 1;
    else counts.removed += 1;
  }
  return counts;
}

function keyedCounts(
  previous: readonly unknown[],
  next: readonly unknown[],
  keyOf: (value: unknown) => string | null,
): SectionChangeCounts {
  const counts = emptyCounts();
  const before = new Map<string, unknown>();
  for (const value of previous) {
    const key = keyOf(value);
    if (key === null || before.has(key)) throw new ReplacementPreviewError("duplicate_id");
    before.set(key, value);
  }
  const after = new Map<string, unknown>();
  for (const value of next) {
    const key = keyOf(value);
    if (key === null || after.has(key)) throw new ReplacementPreviewError("duplicate_id");
    after.set(key, value);
  }
  for (const [key, value] of after) {
    if (!before.has(key)) counts.added += 1;
    else if (!same(before.get(key), value)) counts.changed += 1;
  }
  for (const key of before.keys()) {
    if (!after.has(key)) counts.removed += 1;
  }
  return counts;
}

function fieldOf(value: unknown, field: string): unknown {
  return isRecord(value) ? value[field] : undefined;
}

function idOf(value: unknown): string | null {
  const id = fieldOf(value, "id");
  return typeof id === "string" && id.length > 0 ? id : null;
}

function urlOf(value: string | null): URL | null {
  if (value === null) return null;
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function loopbackHost(host: string): boolean {
  const lower = host.toLowerCase();
  return lower === "localhost" || lower === "127.0.0.1" || lower === "::1" || lower === "[::1]";
}

function collectFlags(next: ConfigurationV1): ReplacementFlag[] {
  const flags = new Set<ReplacementFlag>();
  for (const provider of next.models.providers) {
    const url = urlOf(provider.baseUrl);
    if (provider.baseUrl !== null) flags.add("custom_endpoint");
    if (url !== null && loopbackHost(url.hostname)) flags.add("loopback_endpoint");
    if (provider.enabled) flags.add("enabled_service");
  }
  for (const preset of next.presets.items) {
    if (preset.engine.kind === "deeplx") {
      flags.add("custom_endpoint");
      const url = urlOf(preset.engine.endpointUrl);
      if (url !== null && loopbackHost(url.hostname)) flags.add("loopback_endpoint");
    }
    if (preset.enabled) flags.add("enabled_service");
  }
  for (const capability of ["detect", "ocr", "tts", "dictionary"] as const) {
    for (const channel of next.channels[capability]) {
      if (channel.enabled) flags.add("enabled_service");
    }
  }
  if (next.translation.quick.autoTranslate) flags.add("automatic_sending");
  return [...flags].sort();
}

function countsFor(previous: ConfigurationV1, next: ConfigurationV1): ReplacementCounts {
  const models = emptyCounts();
  addCounts(models, keyedCounts(previous.models.providers, next.models.providers, idOf));
  addCounts(models, keyedCounts(previous.models.items, next.models.items, idOf));

  const channels = emptyCounts();
  for (const capability of ["detect", "ocr", "tts", "dictionary"] as const) {
    addCounts(
      channels,
      keyedCounts(previous.channels[capability], next.channels[capability], idOf),
    );
  }

  return {
    general: flatCounts(
      previous.general as unknown as Record<string, unknown>,
      next.general as unknown as Record<string, unknown>,
    ),
    models,
    presets: keyedCounts(previous.presets.items, next.presets.items, idOf),
    channels,
    translation: flatCounts(
      previous.translation as unknown as Record<string, unknown>,
      next.translation as unknown as Record<string, unknown>,
    ),
  };
}

function canonicalPreviewDigest(
  current: ConfigurationV1,
  next: ConfigurationV1,
  credentials: readonly PortableCredential[] | undefined,
): string {
  // Omitted credentials preserve matching local bindings; an explicit empty set clears them.
  const canonical = JSON.stringify({ current, next, credentials: credentials ?? null });
  return sha256Hex(canonical);
}

/**
 * Previews replacing the complete portable configuration with `next`. Counts are per section;
 * pending credentials are those whose owner or destination changed; and the digest binds an
 * approval to both the proposal and the current baseline. A duplicate ID or another pending
 * restore never produces a preview.
 */
export function previewReplacement(options: PreviewReplacementOptions): ReplacementPreview {
  const { current, next } = options;
  if (options.pendingRestore === true) throw new ReplacementPreviewError("pending_restore");
  if (!isRecord(current) || !isRecord(next)) {
    throw new ReplacementPreviewError("invalid_baseline");
  }
  const counts = countsFor(current, next);
  const credentials = options.credentials;
  const bindings = planBindings(current, next, credentials ?? []);
  const flags = collectFlags(next);
  if (credentials !== undefined) flags.push("credential_change");
  const digest = canonicalPreviewDigest(current, next, credentials);
  return {
    counts,
    pendingCredentials: bindings.replacements.length,
    localExclusions: options.localExclusions ?? 0,
    flags,
    digest,
  };
}
