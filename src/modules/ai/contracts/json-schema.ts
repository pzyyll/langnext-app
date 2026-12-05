export type JsonSchemaPrimitive = string | number | boolean | null;

export type JsonSchemaValue = JsonSchemaPrimitive | readonly JsonSchemaValue[] | JsonSchema;

/** Read-only JSON Schema object passed to buffered adapters for native output constraints. */
export type JsonSchema = {
  readonly [key: string]: JsonSchemaValue;
};

/** Named JSON Schema contract sent to buffered text generation. */
export interface StructuredOutputRequest {
  readonly name: string;
  readonly schema: JsonSchema;
}
