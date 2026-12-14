import type { Api } from "@earendil-works/pi-ai";
import { GEMINI_INTERACTIONS_API } from "../apis/gemini-interactions/shared";
import type { GenerationCapabilities } from "../contracts/generation";

const API_CAPABILITIES: Partial<Record<Api, GenerationCapabilities>> = {
  "openai-completions": { text: true, image: true },
  "openai-responses": { text: true, image: true },
  "anthropic-messages": { text: true, image: true },
  [GEMINI_INTERACTIONS_API]: { text: true, image: true },
  "google-generative-ai": { text: true, image: true },
};

/** Wire APIs with an integrated execution binding in this application build. */
export const EXECUTABLE_APIS: readonly Api[] = Object.keys(API_CAPABILITIES) as Api[];

/** Returns whether this build can execute generation requests over `api`. */
export function isExecutableApi(api: Api): boolean {
  return getApiCapabilities(api) !== null;
}

/** Returns generation capabilities for `api`, or `null` when this build does not implement it. */
export function getApiCapabilities(api: Api): GenerationCapabilities | null {
  if (!Object.prototype.hasOwnProperty.call(API_CAPABILITIES, api)) {
    return null;
  }
  return API_CAPABILITIES[api] ?? null;
}
