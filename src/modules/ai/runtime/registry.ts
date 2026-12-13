import type { Api } from "@earendil-works/pi-ai";
import { t } from "nsh/i18n";
import {
  collectProviderDefinitionIssues,
  createIntegrationRegistry,
  getIntegrationRegistry,
  type IntegrationRegistry,
} from "../../../framework/integrations/registry";
import type { ProviderTypeId } from "../contracts/channel";
import { ProviderProtocolError } from "../contracts/errors";
import type { ProtocolDefinition, ProtocolId } from "../contracts/protocol";
import type { ProviderDefinition } from "../contracts/provider";

/** Explicit module lookup and validation over registered AI integrations. */
export interface AiRegistry {
  registerProtocol(definition: ProtocolDefinition): void;
  registerProvider(definition: ProviderDefinition): void;
  getProtocol(id: ProtocolId): ProtocolDefinition;
  getProvider(id: ProviderTypeId): ProviderDefinition;
  listProtocols(): ProtocolDefinition[];
  listProviders(): ProviderDefinition[];
  isApiSupported(providerTypeId: ProviderTypeId, api: Api): boolean;
}

function invalidRequest(message: string): ProviderProtocolError {
  return new ProviderProtocolError("invalid_request", message);
}

function isBlankId(value: unknown): boolean {
  return typeof value !== "string" || value.trim().length === 0;
}

function buildAiRegistryView(resolveBackend: () => IntegrationRegistry): AiRegistry {
  function invalidProvider(id: ProviderTypeId): ProviderProtocolError {
    return invalidRequest(t("ai.error.invalidProvider", { id }));
  }

  function registerProtocol(definition: ProtocolDefinition): void {
    const registry = resolveBackend();
    const id = definition.id;
    if (isBlankId(id)) {
      throw invalidRequest(t("ai.error.unknownProtocol", { id: String(id) }));
    }
    if (registry.find("protocol", id) !== null) {
      throw invalidRequest(t("ai.error.duplicateModule", { id }));
    }
    registry.registerProtocol(definition);
  }

  function registerProvider(definition: ProviderDefinition): void {
    const registry = resolveBackend();
    const id = definition.id;
    if (isBlankId(id)) {
      throw invalidProvider(String(id));
    }
    if (registry.find("provider", id) !== null) {
      throw invalidRequest(t("ai.error.duplicateModule", { id }));
    }
    for (const issue of collectProviderDefinitionIssues(
      definition,
      (api) => registry.find("protocol", api) !== null,
    )) {
      if (issue.code === "unknown_protocol" && issue.api !== undefined) {
        throw invalidRequest(t("ai.error.unknownProtocol", { id: issue.api }));
      }
      throw invalidProvider(id);
    }
    registry.registerProvider(definition);
  }

  function getProtocol(id: ProtocolId): ProtocolDefinition {
    const found = resolveBackend().find("protocol", id);
    if (found === null) {
      throw invalidRequest(t("ai.error.unknownProtocol", { id }));
    }
    return found;
  }

  function getProvider(id: ProviderTypeId): ProviderDefinition {
    const found = resolveBackend().find("provider", id);
    if (found === null) {
      throw invalidRequest(t("ai.error.unknownProvider", { id }));
    }
    return found;
  }

  return {
    registerProtocol,
    registerProvider,
    getProtocol,
    getProvider,
    listProtocols: () => resolveBackend().list("protocol"),
    listProviders: () => resolveBackend().list("provider"),
    isApiSupported: (providerTypeId, api) =>
      getProvider(providerTypeId).supportedApis.includes(api),
  };
}

/**
 * Creates an isolated registry backed by an isolated `IntegrationRegistry` so
 * unit tests share exact validation rules with production without global state.
 */
export function createAiRegistry(): AiRegistry {
  const backend = createIntegrationRegistry();
  return buildAiRegistryView(() => backend);
}

/**
 * The production runtime registry. It is a thin view over the shared
 * integration registry, so no second module table exists.
 */
export const aiRegistry: AiRegistry = buildAiRegistryView(getIntegrationRegistry);
