import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getLifiToolDefinitions } from "../../src/tools/lifi/index.js";

const CHAINS = [
  { id: 1, name: "Ethereum", metamask: { rpcUrls: ["https://ethereum.example"] } },
  { id: 8453, name: "Base", metamask: { rpcUrls: ["https://base.example"] } },
];

const unhandledRejection = vi.fn();
const fetchMock = vi.fn();

function callTool(name: string) {
  const tool = getLifiToolDefinitions().find((definition) => definition.name === name);
  if (!tool) throw new Error(`${name} is not registered`);
  return tool.handler({});
}

// Uses the real library, because the failure sits in how it loads the chain list.
describe("LI.FI's chain list", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.stubGlobal("fetch", fetchMock);
    process.on("unhandledRejection", unhandledRejection);
  });

  afterEach(() => {
    process.off("unhandledRejection", unhandledRejection);
    vi.unstubAllGlobals();
  });

  it("returns an error and leaves nothing unhandled when LI.FI can't be reached", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));

    const result = await callTool("lifi_get_chains");
    // Node reports unhandled rejections once the pending promises are done.
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(result.isError).toBe(true);
    expect(unhandledRejection).not.toHaveBeenCalled();
  });

  it("asks again after a failure, and only once after that", async () => {
    const { loadLifiChains } = await import("../../src/lifi/config.js");
    const lifi = await import("@lifi/sdk");
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    fetchMock.mockImplementation(async () => Response.json({ chains: CHAINS }));

    await expect(loadLifiChains()).rejects.toThrow("fetch failed");
    await loadLifiChains();
    await loadLifiChains();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain(
      "/chains?chainTypes=EVM%2CSVM%2CUTXO%2CMVM"
    );
    await expect(lifi.config.getChainById(8453)).resolves.toMatchObject({ name: "Base" });
  });
});
