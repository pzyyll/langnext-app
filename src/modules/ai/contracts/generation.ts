import type { ModelThinkingLevel } from "@earendil-works/pi-ai";

export type RequestOperation =
  | { kind: "catalog" }
  | { kind: "model"; modelId: string; stream?: boolean };

export interface TextGenerationRequest {
  modelId: string;
  system: string;
  user: string;
  temperature?: number | null;
  maxOutputTokens?: number | null;
  /** Selected level for this request; omitted means the provider default. */
  thinkingLevel?: ModelThinkingLevel;
}

export interface ImageInput {
  mimeType: "image/png";
  base64: string;
}

export interface ImageTextGenerationRequest {
  modelId: string;
  system: string;
  user: string;
  maxOutputTokens?: number | null;
  /** Selected level for this request; omitted means the provider default. */
  thinkingLevel?: ModelThinkingLevel;
  image: ImageInput;
}

/** Operation capabilities declared by an executable wire API. */
export interface GenerationCapabilities {
  readonly text: boolean;
  readonly image: boolean;
}
