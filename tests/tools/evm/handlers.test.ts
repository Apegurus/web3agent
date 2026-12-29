import { describe, expect, it } from "vitest";
import { getChainById } from "../../../src/chains/registry.js";
import { evmGetSupportedNetworks } from "../../../src/tools/evm/handlers.js";

interface NetworkList {
  count: number;
  networks: { chainId: number; name: string; nativeCurrency: string }[];
}

describe("evm_get_supported_networks", () => {
  it("lists every chain once, with the definition that all tools use", async () => {
    const { structuredContent } = await evmGetSupportedNetworks({});
    const { count, networks } = structuredContent?.data as NetworkList;

    expect(networks).toContainEqual({ chainId: 1, name: "Ethereum", nativeCurrency: "ETH" });
    expect(networks).toContainEqual({ chainId: 999, name: "HyperEVM", nativeCurrency: "HYPE" });
    for (const { chainId, name } of networks) expect(name).toBe(getChainById(chainId)?.name);

    const ids = networks.map(({ chainId }) => chainId);
    expect(ids).toEqual([...new Set(ids)].sort((a, b) => a - b));
    expect(count).toBe(ids.length);
    expect(count).toBeGreaterThan(600);
  });
});
