import type { Api } from "@earendil-works/pi-ai";
import { t } from "nsh/i18n";
import { ProviderProtocolError } from "../contracts/errors";
import type { RequestOperation } from "../contracts/generation";
import type { ProviderDefinition } from "../contracts/provider";
import type { AiClientInput } from "./client";
import { isExecutableApi } from "./executable-apis";
import type { AiRegistry } from "./registry";

export interface ResolvedConnection {
  baseUrl: string;
  credential: string | null;
}

interface ResolvedOperation {
  provider: ProviderDefinition;
  api: Api;
  connection: ResolvedConnection;
  operation: RequestOperation;
}

export function unsupportedProtocol(): ProviderProtocolError {
  return new ProviderProtocolError("invalid_request", t("models.error.unsupportedProtocol"));
}

function normalizedRoot(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed.replace(/\/+$/, "") : null;
}

export function assertSameOrigin(configuredRoot: string, adjustedRoot: string): void {
  let base: URL;
  let next: URL;
  try {
    base = new URL(configuredRoot);
    next = new URL(adjustedRoot);
  } catch {
    throw new ProviderProtocolError("invalid_request", t("ai.error.providerOriginChanged"));
  }
  if (base.origin !== next.origin) {
    throw new ProviderProtocolError("invalid_request", t("ai.error.providerOriginChanged"));
  }
}

/**
 * Resolves the provider policy before calling discovery or generation: validate the selected
 * wire API against the provider's allowlist and integrated bindings, and apply the root policy.
 */
export function resolveOperation(
  registry: AiRegistry,
  input: AiClientInput,
  operation: RequestOperation,
): ResolvedOperation {
  const provider: ProviderDefinition = registry.getProvider(input.providerTypeId);
  const api = input.api;
  if (!provider.supportedApis.includes(api) || !isExecutableApi(api)) {
    throw unsupportedProtocol();
  }

  const isBuiltinCatalog = operation.kind === "catalog" && provider.discovery?.kind === "builtin";
  const root = normalizedRoot(input.baseUrl) ?? normalizedRoot(provider.defaultBaseUrl);
  if (!root && !isBuiltinCatalog) {
    throw new ProviderProtocolError("invalid_request", t("models.error.baseUrlRequired"));
  }

  let baseUrl = root ?? "";
  if (root && provider.resolveBaseUrl) {
    const adjusted = provider.resolveBaseUrl({ baseUrl: root, api, operation });
    assertSameOrigin(root, adjusted);
    baseUrl = normalizedRoot(adjusted) ?? root;
  }

  return {
    provider,
    api,
    connection: {
      baseUrl,
      credential: input.credential?.trim() || null,
    },
    operation,
  };
}
