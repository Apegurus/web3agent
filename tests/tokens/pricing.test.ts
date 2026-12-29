import { beforeEach, describe, expect, it, vi } from "vitest";

const mockResilientFetch = vi.hoisted(() => vi.fn());
vi.mock("../../src/utils/resilient-fetch.js", () => ({
  resilientFetch: mockResilientFetch,
}));

vi.mock("../../src/tokens/coingecko.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/tokens/coingecko.js")>()),
  getTokenPriceUrl: vi.fn().mockReturnValue("https://api.coingecko.com/api/v3"),
  getTokenPriceHeaders: vi.fn().mockReturnValue({}),
}));

import { ORBS_CHAIN_IDS } from "../../src/orbs/chains.js";
import { FALLBACK_PLATFORM_CHAIN_IDS } from "../../src/tokens/coingecko.js";
import { getAssetPriceUsd, getTokenPriceUsd, resetPriceCache } from "../../src/tokens/pricing.js";

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200 });
}

beforeEach(() => {
  resetPriceCache();
  mockResilientFetch.mockReset();
});

describe("getTokenPriceUsd", () => {
  it("returns ~1.0 for known stablecoins without network call", async () => {
    // USDC on Ethereum — resolved via registry symbol lookup
    const price = await getTokenPriceUsd("0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", 1);
    expect(price).toBe(1.0);
    expect(mockResilientFetch).not.toHaveBeenCalled();
  });

  it("fetches price from CoinGecko for non-stablecoin", async () => {
    mockResilientFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984": { usd: 7.42 } }),
        { status: 200 }
      )
    );
    const price = await getTokenPriceUsd("0x1f9840a85d5af5bf1d1762f925bdaddc4201f984", 1);
    expect(price).toBe(7.42);
  });

  it("returns cached price on second call within TTL", async () => {
    mockResilientFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984": { usd: 7.42 } }),
        { status: 200 }
      )
    );
    await getTokenPriceUsd("0x1f9840a85d5af5bf1d1762f925bdaddc4201f984", 1);
    const price = await getTokenPriceUsd("0x1f9840a85d5af5bf1d1762f925bdaddc4201f984", 1);
    expect(price).toBe(7.42);
    expect(mockResilientFetch).toHaveBeenCalledTimes(1);
  });

  it("looks a price up again after a minute", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const token = "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984";
    const answer = (usd: number) => jsonResponse({ [token]: { usd }, bitcoin: { usd } });
    try {
      for (const getPrice of [() => getTokenPriceUsd(token, 1), () => getAssetPriceUsd("BTC")]) {
        mockResilientFetch.mockResolvedValueOnce(answer(7)).mockResolvedValueOnce(answer(9));
        expect(await getPrice()).toBe(7);
        vi.advanceTimersByTime(59_000);
        expect(await getPrice()).toBe(7);
        vi.advanceTimersByTime(2_000);
        expect(await getPrice()).toBe(9);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([0, -1, "7.42", null])("asks DexScreener when CoinGecko says %j", async (usd) => {
    const token = "0xunknowntoken";
    const pair = { chainId: "ethereum", priceUsd: "3.50", baseToken: { address: token } };
    mockResilientFetch
      .mockResolvedValueOnce(jsonResponse({ [token]: { usd } }))
      .mockResolvedValueOnce(jsonResponse({ pairs: [pair] }));
    expect(await getTokenPriceUsd(token, 1)).toBe(3.5);
  });

  it.each(["0", "-1", "Infinity", "much", "", undefined])(
    "has no price when DexScreener says %j",
    async (priceUsd) => {
      const token = "0xunknowntoken";
      const pair = { chainId: "ethereum", priceUsd, baseToken: { address: token } };
      mockResilientFetch
        .mockResolvedValueOnce(jsonResponse({}))
        .mockResolvedValueOnce(jsonResponse({ pairs: [pair] }));
      expect(await getTokenPriceUsd(token, 1)).toBeNull();
    }
  );

  it("falls back to DexScreener when CoinGecko fails", async () => {
    // priceUsd is the price of the base token, so a pair that quotes in our token says nothing
    const deepest = { liquidity: { usd: 5_000_000 } };
    const pairs = [
      { ...deepest, chainId: "ethereum", priceUsd: "999", baseToken: { address: "0xother" } },
      { ...deepest, chainId: "bsc", priceUsd: "888", baseToken: { address: "0xunknowntoken" } },
      {
        chainId: "ethereum",
        priceUsd: "0.01",
        baseToken: { address: "0xunknowntoken" },
        liquidity: { usd: 100 },
      },
      {
        chainId: "ethereum",
        priceUsd: "3.50",
        baseToken: { address: "0xUnknownToken" },
        liquidity: { usd: 90_000 },
      },
    ];
    mockResilientFetch
      .mockResolvedValueOnce(new Response("error", { status: 500 }))
      .mockResolvedValueOnce(jsonResponse({ pairs }));
    expect(await getTokenPriceUsd("0xunknowntoken", 1)).toBe(3.5);
  });

  it("prices tokens on Robinhood Chain with both sources", async () => {
    const token = "0x322f0929c4625ed5bad873c95208d54e1c003b2d";
    mockResilientFetch.mockResolvedValueOnce(jsonResponse({ [token]: { usd: 392.55 } }));
    expect(await getTokenPriceUsd(token, 4663)).toBe(392.55);
    expect(mockResilientFetch.mock.calls[0][0]).toContain("/simple/token_price/robinhood?");

    resetPriceCache();
    const pair = { chainId: "robinhood", priceUsd: "392.5", baseToken: { address: token } };
    mockResilientFetch.mockResolvedValueOnce(jsonResponse({}));
    mockResilientFetch.mockResolvedValueOnce(jsonResponse({ pairs: [pair] }));
    expect(await getTokenPriceUsd(token, 4663)).toBe(392.5);
  });

  it("returns null when both sources fail", async () => {
    mockResilientFetch.mockResolvedValue(new Response("error", { status: 500 }));
    const price = await getTokenPriceUsd("0xunknowntoken", 1);
    expect(price).toBeNull();
  });

  it("returns null for unsupported chainId", async () => {
    const price = await getTokenPriceUsd("0xsomething", 999999);
    expect(price).toBeNull();
  });
});

describe("getTokenPriceUsd for a chain's own coin", () => {
  const zeroAddress = "0x0000000000000000000000000000000000000000";

  it("uses the price of the wrapped coin", async () => {
    mockResilientFetch.mockResolvedValueOnce(
      jsonResponse({ "0x4200000000000000000000000000000000000006": { usd: 3000 } })
    );
    expect(await getTokenPriceUsd(zeroAddress, 8453)).toBe(3000);
  });

  it("uses the coin's symbol on a chain without a known wrapped coin", async () => {
    mockResilientFetch.mockResolvedValueOnce(jsonResponse({ ethereum: { usd: 3000 } }));
    expect(await getTokenPriceUsd(zeroAddress, 59144)).toBe(3000);
    expect(mockResilientFetch.mock.calls[0][0]).toContain("ids=ethereum");
  });

  it.each([...new Set([...ORBS_CHAIN_IDS, ...Object.values(FALLBACK_PLATFORM_CHAIN_IDS)])])(
    "has a price on chain %i",
    async (chainId) => {
      // The price service knows every coin and token here, so only a gap in our own tables fails
      mockResilientFetch.mockImplementation(async (url: string) => {
        const query = new URL(url).searchParams;
        return jsonResponse({
          [query.get("ids") ?? query.get("contract_addresses") ?? ""]: { usd: 2 },
        });
      });
      expect(await getTokenPriceUsd(zeroAddress, chainId)).toBe(2);
    }
  );

  it("has no price on a test network", async () => {
    expect(await getTokenPriceUsd(zeroAddress, 11155111)).toBeNull();
    expect(mockResilientFetch).not.toHaveBeenCalled();
  });
});

describe("getAssetPriceUsd", () => {
  it.each(["USD", "usdt", "USDC"])("counts %s as a dollar", async (symbol) => {
    expect(await getAssetPriceUsd(symbol)).toBe(1);
    expect(mockResilientFetch).not.toHaveBeenCalled();
  });

  it("looks up a coin it knows, once", async () => {
    mockResilientFetch.mockResolvedValueOnce(jsonResponse({ bitcoin: { usd: 60_000 } }));
    expect(await getAssetPriceUsd("BTC")).toBe(60_000);
    expect(await getAssetPriceUsd("btc")).toBe(60_000);
    expect(mockResilientFetch).toHaveBeenCalledTimes(1);
  });

  it("has no price for a symbol it doesn't know", async () => {
    expect(await getAssetPriceUsd("PEPE")).toBeNull();
    expect(mockResilientFetch).not.toHaveBeenCalled();
  });

  it.each([{}, { bitcoin: { usd: 0 } }, { bitcoin: { usd: "1" } }])(
    "ignores the answer %j",
    async (answer) => {
      mockResilientFetch.mockResolvedValueOnce(jsonResponse(answer));
      expect(await getAssetPriceUsd("BTC")).toBeNull();
    }
  );
});
