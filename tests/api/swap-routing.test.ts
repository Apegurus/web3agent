import { describe, expect, it } from "vitest";
import { selectSameChainSwapProvider } from "../../src/api/swap-routing.js";

describe("same-chain swap provider selection", () => {
  it("uses 0x on Robinhood", () => {
    expect(selectSameChainSwapProvider(4663)).toBe("0x");
  });

  it.each([1, 8453, 42161])("uses Orbs on chain %i", (chainId) => {
    expect(selectSameChainSwapProvider(chainId)).toBe("orbs");
  });
});
