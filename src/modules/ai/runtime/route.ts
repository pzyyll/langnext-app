import { t } from "nsh/i18n";
import { ProviderProtocolError } from "../contracts/errors";
import type {
  ProtocolConnection,
  ProtocolDefinition,
  RequestOperation,
} from "../contracts/protocol";
import type { ProviderDefinition } from "../contracts/provider";
import type { AiClientInput } from "./client";
import type { AiRegistry } from "./registry";

interface ResolvedOperation {
  provider: ProviderDefinition;
  protocol: ProtocolDefinition;
  connection: ProtocolConnection;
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
 * Resolves the provider policy before calling a protocol: validate the selected
 * protocol, pick the catalog protocol for discovery, and apply the root policy.
 */
export function resolveOperation(
  registry: AiRegistry,
  input: AiClientInput,
  operation: RequestOperation,
): ResolvedOperation {
  const provider: ProviderDefinition = registry.getProvider(input.providerTypeId);
  if (!provider.allowedProtocolIds.includes(input.protocolId)) {
    throw unsupportedProtocol();
  }

  const protocolId =
    operation.kind === "catalog" && provider.catalogProtocolId
      ? provider.catalogProtocolId
      : input.protocolId;
  const protocol = registry.getProtocol(protocolId);

  const root = normalizedRoot(input.baseUrl) ?? normalizedRoot(provider.defaultBaseUrl);
  if (!root) {
    throw new ProviderProtocolError("invalid_request", t("models.error.baseUrlRequired"));
  }

  let baseUrl = root;
  if (provider.resolveBaseUrl) {
    const adjusted = provider.resolveBaseUrl({ baseUrl: root, protocolId, operation });
    assertSameOrigin(root, adjusted);
    baseUrl = normalizedRoot(adjusted) ?? root;
  }

  return {
    provider,
    protocol,
    connection: {
      baseUrl,
      credential: input.credential?.trim() || null,
    },
    operation,
  };
}
