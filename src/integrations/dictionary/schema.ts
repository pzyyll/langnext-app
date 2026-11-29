import type { JsonSchema, StructuredOutputRequest } from "../../modules/ai/contracts/json-schema";

/** Closed, portable JSON Schema shared across native structured-output requests and validation. */
export const DICTIONARY_ENTRY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "found",
    "term",
    "phonetics",
    "senses",
    "forms",
    "synonyms",
    "contextSenseSummary",
    "contextNote",
  ],
  properties: {
    found: { type: "boolean" },
    term: { type: "string" },
    phonetics: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["label", "ipa"],
        properties: {
          label: { type: "string" },
          ipa: { type: "string" },
        },
      },
    },
    senses: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["partOfSpeech", "glosses", "example", "exampleTranslation"],
        properties: {
          partOfSpeech: { type: "string" },
          glosses: {
            type: "array",
            items: { type: "string" },
          },
          example: { type: "string" },
          exampleTranslation: { type: "string" },
        },
      },
    },
    forms: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["label", "value"],
        properties: {
          label: { type: "string" },
          value: { type: "string" },
        },
      },
    },
    synonyms: {
      type: "array",
      items: { type: "string" },
    },
    contextSenseSummary: { type: "string" },
    contextNote: { type: "string" },
  },
} as const satisfies JsonSchema;

/** Named response format contract for AI dictionary lookups. */
export const DICTIONARY_RESPONSE_FORMAT: StructuredOutputRequest = {
  name: "dictionary_entry",
  schema: DICTIONARY_ENTRY_SCHEMA,
};
