import type {
  ProtocolConnection,
  ProtocolContext,
  ProtocolDefinition,
  RequestOperation,
  ResolvedRequestTarget,
} from "../../contracts/protocol";
import {
  ANTHROPIC_API_VERSION,
  ANTHROPIC_MAX_CATALOG_PAGES,
  ANTHROPIC_OFFICIAL_API_VERSION,
  anthropicCatalogTarget,
  anthropicHeaders,
  anthropicRoot,
  discoverAnthropicModels,
} from "../../discovery/anthropic";
import { requireModelId } from "../shared";

export { ANTHROPIC_API_VERSION, ANTHROPIC_MAX_CATALOG_PAGES, ANTHROPIC_OFFICIAL_API_VERSION };

/** Anthropic Messages wire API; generation is handled by Pi. */
export const anthropicProtocol: ProtocolDefinition = {
  id: "anthropic-messages",
  labelKey: "ai.protocol.anthropic",
  capabilities: { text: true, image: true },

  resolveTarget(
    connection: ProtocolConnection,
    operation: RequestOperation,
  ): ResolvedRequestTarget {
    if (operation.kind === "catalog") {
      return anthropicCatalogTarget(connection, operation.queryExtras);
    }
    requireModelId(operation);
    return {
      method: "POST",
      url: `${anthropicRoot(connection.baseUrl)}/v1/messages`,
      headers: {
        ...anthropicHeaders(connection),
        "Content-Type": "application/json",
      },
    };
  },

  async listModels(connection: ProtocolConnection, context: ProtocolContext) {
    return discoverAnthropicModels(connection, context);
  },
};
