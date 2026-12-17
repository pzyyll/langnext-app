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
import type { ProviderDefinition } from "../contracts/provider";
import { isExecutableApi } from "./executable-apis";

/** Explicit module lookup and validation over registered AI integrations. */
export interface AiRegistry {
  registerProvider(definition: ProviderDefinition): void;
  getProvider(id: ProviderTypeId): ProviderDefinition;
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

  function registerProvider(definition: ProviderDefinition): void {
    const registry = resolveBackend();
    const id = definition.id;
    if (isBlankId(id)) {
      throw invalidProvider(String(id));
    }
    if (registry.find("provider", id) !== null) {
      throw invalidRequest(t("ai.error.duplicateModule", { id }));
    }
    for (const issue of collectProviderDefinitionIssues(definition, isExecutableApi)) {
      if (issue.code === "unknown_protocol" && issue.api !== undefined) {
        throw invalidRequest(t("ai.error.unknownProtocol", { id: issue.api }));
      }
      throw invalidProvider(id);
    }
    registry.registerProvider(definition);
  }

  function getProvider(id: ProviderTypeId): ProviderDefinition {
    const found = resolveBackend().find("provider", id);
    if (found === null) {
      throw invalidRequest(t("ai.error.unknownProvider", { id }));
    }
    return found;
  }

  return {
    registerProvider,
    getProvider,
    listProviders: () => resolveBackend().list("provider"),
    isApiSupported: (providerTypeId, api) =>
      isExecutableApi(api) && getProvider(providerTypeId).supportedApis.includes(api),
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
