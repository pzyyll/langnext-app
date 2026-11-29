import { expect, test } from "nsh/test";
import { DICTIONARY_ENTRY_SCHEMA, DICTIONARY_RESPONSE_FORMAT } from "./schema";

const ALLOWED_TYPES = new Set(["object", "array", "string", "boolean"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertPortableClosedSchema(node: unknown, path = "$"): void {
  if (!isRecord(node)) {
    throw new Error(`${path}: schema node must be an object`);
  }
  const type = node.type;
  if (typeof type !== "string" || !ALLOWED_TYPES.has(type)) {
    throw new Error(`${path}: unsupported schema type ${String(type)}`);
  }

  if (type === "object") {
    if (node.additionalProperties !== false) {
      throw new Error(`${path}: object must set additionalProperties: false`);
    }
    if (!isRecord(node.properties)) {
      throw new Error(`${path}: object must define properties`);
    }
    const propertyKeys = Object.keys(node.properties);
    if (!Array.isArray(node.required)) {
      throw new Error(`${path}: object must define required array`);
    }
    const required = node.required as unknown[];
    if (
      required.length !== propertyKeys.length ||
      propertyKeys.some((key) => !required.includes(key))
    ) {
      throw new Error(`${path}: required must list every property key exactly`);
    }
    for (const key of propertyKeys) {
      assertPortableClosedSchema(node.properties[key], `${path}.properties.${key}`);
    }
  } else if (type === "array") {
    if (!isRecord(node.items)) {
      throw new Error(`${path}: array must declare items schema`);
    }
    assertPortableClosedSchema(node.items, `${path}.items`);
  }
}

test("dictionary schema: exports portable closed schema and response format", () => {
  expect(DICTIONARY_RESPONSE_FORMAT).toEqual({
    name: "dictionary_entry",
    schema: DICTIONARY_ENTRY_SCHEMA,
  });

  assertPortableClosedSchema(DICTIONARY_ENTRY_SCHEMA);

  expect(DICTIONARY_ENTRY_SCHEMA).toEqual({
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
  });
});
