import type { Chain } from "viem";
import * as viemChains from "viem/chains";
import { describe, expect, it } from "vitest";
import { getChainById, getChainByName, isSupported } from "../../src/chains/registry.js";

describe("chain registry", () => {
  it("looks up well-known chains by ID", () => {
    const base = getChainById(8453);
    expect(base).toBeDefined();
    expect(base?.id).toBe(8453);
    expect(base?.name).toBe("Base");

    const ethereum = getChainById(1);
    expect(ethereum).toBeDefined();
    expect(ethereum?.id).toBe(1);
  });

  it("returns undefined for non-existent chain ID", () => {
    expect(getChainById(2147483647)).toBeUndefined();
  });

  it("looks up chain by name case-insensitively", () => {
    const chain = getChainByName("base");
    expect(chain).toBeDefined();
    expect(chain?.id).toBe(8453);

    const upper = getChainByName("Base");
    expect(upper).toBeDefined();
    expect(upper?.id).toBe(8453);
  });

  it("returns undefined for unknown chain name", () => {
    expect(getChainByName("nonexistent-chain-xyz")).toBeUndefined();
  });

  it("isSupported returns true for well-known chains", () => {
    expect(isSupported(1)).toBe(true); // Ethereum
    expect(isSupported(8453)).toBe(true); // Base
    expect(isSupported(137)).toBe(true); // Polygon
    expect(isSupported(42161)).toBe(true); // Arbitrum
  });

  it("isSupported returns false for non-existent chains", () => {
    expect(isSupported(2147483647)).toBe(false);
  });

  it("uses the definition we chose for every chain ID that viem defines in different ways", () => {
    const definitions = new Map<number, Set<string>>();
    for (const chain of Object.values(viemChains) as Chain[]) {
      if (typeof chain !== "object") continue;
      const known = definitions.get(chain.id) ?? new Set();
      definitions.set(chain.id, known.add(`${chain.name}, ${chain.rpcUrls.default.http[0]}`));
    }
    const unclear = [...definitions].filter(([, known]) => known.size > 1).map(([id]) => id);

    // If this fails after an update of viem, choose a definition in src/chains/registry.ts.
    expect(
      Object.fromEntries(
        unclear.map((id) => [
          id,
          [getChainById(id)?.name, getChainById(id)?.rpcUrls.default.http[0]],
        ])
      )
    ).toEqual({
      9: ["Quai Network Mainnet", "https://rpc.quai.network/cyprus1"],
      166: ["Nomina", "https://mainnet.nomina.io"],
      260: ["Guru Network Mainnet", "https://rpc-main.gurunetwork.ai"],
      270: ["ZKsync CLI Local Node", "http://localhost:3050"],
      463: ["Areum", "https://mainnet-rpc.areum.network"],
      999: ["HyperEVM", "https://rpc.hyperliquid.xyz/evm"],
      1001: ["Kairos Testnet", "https://public-en-kairos.node.kaia.io"],
      1337: ["Localhost", "http://127.0.0.1:8545"],
      8217: ["Kaia", "https://public-en.node.kaia.io"],
      8453: ["Base", "https://mainnet.base.org"],
      9496: ["Load Alphanet", "https://alphanet.load.network"],
      31337: ["Anvil", "http://127.0.0.1:8545"],
      84532: ["Base Sepolia", "https://sepolia.base.org"],
      91342: ["GIWA Sepolia", "https://sepolia-rpc.giwa.io"],
      200901: ["Bitlayer Mainnet", "https://rpc.bitlayer.org"],
    });
  });

  it("finds a chain by the name of the definition in use only", () => {
    expect(getChainByName("HyperEVM")?.id).toBe(999);
    expect(getChainByName("Zora Goerli Testnet")).toBeUndefined();
  });

  it("means the main network when a test network has the same name", () => {
    expect(getChainByName("Telos")?.id).toBe(40);
    expect(getChainById(41)?.testnet).toBe(true);
  });

  it("includes all viem chains (not a hardcoded subset)", () => {
    // Spot-check chains that were NOT in the old 17-chain whitelist
    // to verify we're using the full viem registry
    expect(isSupported(250)).toBe(true); // Fantom
    expect(isSupported(1284)).toBe(true); // Moonbeam
    expect(isSupported(43114)).toBe(true); // Avalanche
  });
});
