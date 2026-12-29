import { z } from "zod";

/** Above this size a schema mostly repeats itself, so repeated parts become `$ref`s. */
const INLINE_LIMIT_BYTES = 10_000;

function convert(schema: z.ZodType, reused: "inline" | "ref"): Record<string, unknown> {
  return z.toJSONSchema(schema, {
    io: "input",
    target: "draft-7",
    reused,
    unrepresentable: "any",
    override: ({ zodSchema, jsonSchema }) => {
      const def = zodSchema._zod.def;
      // Tools drop fields they do not know, so describe objects as closed.
      if (def.type === "object" && !def.catchall) jsonSchema.additionalProperties = false;
      // Limits zod adds to every record and integer. They tell an agent nothing.
      if (def.type === "record") jsonSchema.propertyNames = undefined;
      if (jsonSchema.minimum === Number.MIN_SAFE_INTEGER) jsonSchema.minimum = undefined;
      if (jsonSchema.maximum === Number.MAX_SAFE_INTEGER) jsonSchema.maximum = undefined;
    },
  });
}

/** Describes a tool's input as JSON Schema (draft-07). Every connected agent loads this text. */
export function zodToJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const inline = convert(schema, "inline");
  return JSON.stringify(inline).length > INLINE_LIMIT_BYTES ? convert(schema, "ref") : inline;
}
