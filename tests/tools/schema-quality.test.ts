import { describe, expect, it } from "vitest";
import { ZodDefault, ZodNullable, ZodObject, ZodOptional, type ZodType } from "zod";

/** A field counts as described when the field or the type it wraps has a description. */
function isDescribed(field: unknown): boolean {
  if ((field as ZodType).description) return true;
  const isWrapper =
    field instanceof ZodOptional || field instanceof ZodDefault || field instanceof ZodNullable;
  return isWrapper && isDescribed(field.unwrap());
}

const schemaFileModules = {
  ...import.meta.glob("../../src/**/schemas.ts", { eager: true }),
  ...import.meta.glob("../../src/**/schemas/*.ts", { eager: true }),
};

const schemaFiles = Object.keys(schemaFileModules).sort();

// Internal schemas that are not user-facing — skip .describe() checks
const INTERNAL_SCHEMAS = new Set([
  "operationResumeStateSchema",
  "orbsSwapResumeStateStateSchema",
  "orbsOrderResumeStateStateSchema",
  "lifiBridgeResumeStateStateSchema",
]);

// Only object schemas are tool inputs and outputs
const allSchemas = new Map<string, ZodObject>();
for (const mod of Object.values(schemaFileModules)) {
  for (const [name, value] of Object.entries(mod as Record<string, unknown>)) {
    if (name.endsWith("Schema") && !INTERNAL_SCHEMAS.has(name) && value instanceof ZodObject) {
      allSchemas.set(name, value);
    }
  }
}

describe("schema quality", () => {
  it("auto-discovered schema files", () => {
    expect(schemaFiles.length).toBeGreaterThan(0);
  });

  it("found schemas to test", () => {
    expect(allSchemas.size).toBeGreaterThan(0);
  });

  for (const [name, schema] of allSchemas) {
    it(`${name} — all fields have .describe()`, () => {
      const missing = Object.keys(schema.shape).filter((key) => !isDescribed(schema.shape[key]));
      expect(missing, `${name} has fields missing .describe()`).toEqual([]);
    });
  }
});
