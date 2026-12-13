import type { AnyModel } from "@earendil-works/pi-ai";
import type { JsonHttpClient } from "../runtime/http";
import type { RemoteModelRecord } from "./model";

/** Transient endpoint and credential used by remote catalog discovery. */
export interface DiscoveryConnection {
  baseUrl: string;
  credential: string | null;
}

/** Per-call HTTP boundary and cancellation policy for catalog discovery. */
export interface DiscoveryContext {
  http: JsonHttpClient;
  signal?: AbortSignal;
  timeoutMs?: number;
}

/** Strategy function that fetches raw model records from one remote API shape. */
export type RemoteDiscoveryFn = (
  connection: DiscoveryConnection,
  context: DiscoveryContext,
) => Promise<RemoteModelRecord[]>;

/** Declares whether a provider discovers models over HTTP or reads a bundled Pi catalog. */
export type ProviderDiscoveryStrategy =
  | {
      kind: "remote";
      /** Omitted when a flexible provider (such as Custom) picks a strategy by selected `api`. */
      discover?: RemoteDiscoveryFn;
    }
  | {
      kind: "builtin";
      /**
       * Stage 3 isolated/factory hook; when omitted, reads the provider's official Pi catalog.
       * Stage 4 replaces the lookup source with `ProviderDefinition.createPiProvider`.
       */
      getModels?: () => readonly AnyModel[];
    };
