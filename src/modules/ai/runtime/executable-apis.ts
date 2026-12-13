import type { Api } from "@earendil-works/pi-ai";
import { GEMINI_INTERACTIONS_API } from "../protocols/gemini/shared";

/** Wire APIs with an integrated execution binding in this application build. */
export const EXECUTABLE_APIS: readonly Api[] = [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
  GEMINI_INTERACTIONS_API,
  "google-generative-ai",
];

/** Returns whether this build can execute generation requests over `api`. */
export function isExecutableApi(api: Api): boolean {
  return EXECUTABLE_APIS.includes(api);
}
