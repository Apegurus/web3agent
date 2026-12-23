import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string): string => readFileSync(join(process.cwd(), path), "utf-8");

// npm, the MCP Registry and the Smithery bundle each carry their own copy of the version. A stale
// copy keeps launching the previous release.
describe("release version", () => {
  const { version } = JSON.parse(read("package.json")) as { version: string };

  it("matches the registry and bundle manifests", () => {
    const registry = JSON.parse(read("server.json")) as {
      version: string;
      packages: Array<{ version: string }>;
    };
    const bundle = JSON.parse(read("mcpb/manifest.json")) as { version: string };

    expect(registry.version).toBe(version);
    expect(registry.packages.map((entry) => entry.version)).toEqual([version]);
    expect(bundle.version).toBe(version);
  });

  it.each(["mcpb/server/web3agent.mjs", "mcpb/README.md", "README.md"])(
    "matches every pinned package in %s",
    (path) => {
      const pinned = [...read(path).matchAll(/web3agent@(\d+\.\d+\.\d+)/g)].map(
        (match) => match[1]
      );

      expect(pinned.length).toBeGreaterThan(0);
      expect([...new Set(pinned)]).toEqual([version]);
    }
  );
});
