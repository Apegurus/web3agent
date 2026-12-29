import { describe, expect, it } from "vitest";
import { z } from "zod";
import { uniswapV4CalculationInputSchema } from "../../src/api/schemas/uniswap-v4/calculation-inputs.js";
import { zodToJsonSchema } from "../../src/utils/json-schema.js";

describe("zodToJsonSchema", () => {
  it("describes each field, which ones are required, and no zod-only limits", () => {
    const schema = z.object({
      chainId: z.number().int().describe("Chain ID"),
      headers: z.record(z.string(), z.string()).optional(),
      side: z.enum(["buy", "sell"]).default("buy"),
    });

    expect(zodToJsonSchema(schema)).toStrictEqual({
      $schema: "http://json-schema.org/draft-07/schema#",
      type: "object",
      properties: {
        chainId: { type: "integer", description: "Chain ID" },
        headers: { type: "object", additionalProperties: { type: "string" } },
        side: { type: "string", enum: ["buy", "sell"], default: "buy" },
      },
      required: ["chainId"],
      additionalProperties: false,
    });
  });

  it("keeps small schemas free of references, which some MCP clients do not resolve", () => {
    const token = z.object({ address: z.string() });

    const text = JSON.stringify(zodToJsonSchema(z.object({ from: token, to: token })));

    expect(text).not.toContain("$ref");
  });

  it("uses references where writing repeated parts out would make a schema huge", () => {
    const schema = zodToJsonSchema(uniswapV4CalculationInputSchema);

    const text = JSON.stringify(schema);
    const references = Array.from(text.matchAll(/"#\/definitions\/([^"]+)"/g), (match) => match[1]);

    // About 25 KB with references, over 100 KB without.
    expect(text.length).toBeLessThan(40_000);
    expect(references.length).toBeGreaterThan(0);
    expect(Object.keys(schema.definitions as object)).toEqual(expect.arrayContaining(references));
  });
});
