import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { SERVER_INSTRUCTIONS } from "../../src/runtime/server.js";
import type { ToolCatalogEntry } from "../../src/runtime/types.js";

const home = mkdtempSync(join(tmpdir(), "web3agent-text-"));
let tools: ToolCatalogEntry[] = [];

beforeAll(async () => {
  vi.stubEnv("HOME", home);
  const { createRuntime } = await import("../../src/runtime/index.js");
  const runtime = await createRuntime();
  tools = runtime.listTools();
  await runtime.shutdown();
}, 60_000);

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

/** Finds names like `evm_get_balance` and prefixes like `evm_` or `evm_*` that match no tool. */
function unknownToolNames(text: string): string[] {
  const mentioned = text.match(/(?<![\w*])[a-z][a-z0-9]*_[a-z0-9_]*\*?/g) ?? [];
  return [...new Set(mentioned)].filter((name) =>
    /[_*]$/.test(name)
      ? !tools.some((tool) => tool.name.startsWith(name.replace("*", "")))
      : !tools.some((tool) => tool.name === name)
  );
}

// An agent that reads about a tool that does not exist wastes a call on it.
describe("text written for agents names only tools that exist", () => {
  it("in the server instructions", () => {
    expect(unknownToolNames(SERVER_INSTRUCTIONS)).toEqual([]);
  });

  it("in the tool descriptions", () => {
    expect(unknownToolNames(tools.map((tool) => tool.description).join("\n"))).toEqual([]);
  });

  it("in WEB3_CONTEXT.md", () => {
    expect(unknownToolNames(readFileSync("WEB3_CONTEXT.md", "utf8"))).toEqual([]);
  });
});
