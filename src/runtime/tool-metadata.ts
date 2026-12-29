import type { Tool } from "@modelcontextprotocol/sdk/types.js";

export function normalizeInputSchema(
  schema: Record<string, unknown> | object
): Tool["inputSchema"] {
  const candidate = schema as { type?: unknown } & Record<string, unknown>;
  return {
    ...candidate,
    type: "object",
  };
}
