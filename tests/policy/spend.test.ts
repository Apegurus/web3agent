import { zeroAddress } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getTokenPriceUsd: vi.fn(),
  getAssetPriceUsd: vi.fn(),
  getTokenMetadata: vi.fn(),
}));

vi.mock("../../src/tokens/pricing.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/tokens/pricing.js")>()),
  getTokenPriceUsd: mocks.getTokenPriceUsd,
  getAssetPriceUsd: mocks.getAssetPriceUsd,
}));

vi.mock("../../src/evm/services.js", () => ({
  getPublicClientCached: vi.fn(),
  getTokenMetadata: mocks.getTokenMetadata,
}));

import { NO_SPEND, UNKNOWN_SPEND, quoteSpend, tokenSpend } from "../../src/policy/spend.js";

const BASE = 8453;
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const OTHER_TOKEN = "0x1111111111111111111111111111111111111111";
const MAX_UINT256 = (2n ** 256n - 1n).toString();

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getTokenPriceUsd.mockImplementation(async (token: string) =>
    token === zeroAddress ? 3000 : 1
  );
  mocks.getAssetPriceUsd.mockResolvedValue(1);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("quoteSpend", () => {
  it("knows that nothing leaves, and that a value is unknown", async () => {
    expect(await quoteSpend(NO_SPEND)).toEqual({ usd: 0, knownUsd: 0, priced: [], text: "" });
    expect(await quoteSpend(UNKNOWN_SPEND)).toEqual({
      usd: null,
      knownUsd: 0,
      priced: [],
      text: "value unknown",
    });
  });

  it("prices a token", async () => {
    expect(await quoteSpend(tokenSpend(BASE, USDC, "5000000"))).toEqual({
      usd: 5,
      knownUsd: 5,
      priced: [USDC],
      text: "5 USDC on Base, about $5.00",
    });
  });

  it("prices the chain's own coin and says how much of it is spent", async () => {
    expect(await quoteSpend(tokenSpend(BASE, zeroAddress, "10000000000000000"))).toEqual({
      usd: 30,
      knownUsd: 30,
      priced: [zeroAddress],
      native: { chainId: BASE, amount: "10000000000000000", usd: 30 },
      text: "0.01 ETH on Base, about $30.00",
    });
  });

  it("adds up several tokens", async () => {
    const amounts = [
      { token: zeroAddress, amount: "10000000000000000" },
      { token: USDC, amount: "20000000" },
    ];
    expect(await quoteSpend({ kind: "tokens", chainId: BASE, amounts })).toEqual({
      usd: 50,
      knownUsd: 50,
      priced: [zeroAddress, USDC],
      native: { chainId: BASE, amount: "10000000000000000", usd: 30 },
      text: "0.01 ETH and 20 USDC on Base, about $50.00",
    });
  });

  it("knows how much of the chain's own coin leaves, even without its price", async () => {
    mocks.getTokenPriceUsd.mockResolvedValue(null);
    expect(await quoteSpend(tokenSpend(BASE, zeroAddress, "10000000000000000"))).toEqual({
      usd: null,
      knownUsd: 0,
      priced: [],
      native: { chainId: BASE, amount: "10000000000000000", usd: 0 },
      text: "0.01 ETH on Base, value unknown",
    });
  });

  it("knows that a contract can take more than what is sent along", async () => {
    const amounts = [{ token: zeroAddress, amount: "10000000000000000" }];
    expect(await quoteSpend({ kind: "tokens", chainId: BASE, amounts, partial: true })).toEqual({
      usd: null,
      knownUsd: 30,
      priced: [zeroAddress],
      native: { chainId: BASE, amount: "10000000000000000", usd: 30 },
      text: "0.01 ETH on Base, about $30.00 plus an unknown value",
    });
  });

  it.each([
    ["has no price", async () => null],
    ["can't be priced right now", async () => Promise.reject(new Error("offline"))],
  ])("keeps the part it knows when one token %s", async (_case, getOtherPrice) => {
    mocks.getTokenPriceUsd.mockImplementation(async (token: string) =>
      token === zeroAddress ? 3000 : getOtherPrice()
    );
    const amounts = [
      { token: zeroAddress, amount: "10000000000000000" },
      { token: USDC, amount: "20000000" },
    ];
    expect(await quoteSpend({ kind: "tokens", chainId: BASE, amounts })).toEqual({
      usd: null,
      knownUsd: 30,
      priced: [zeroAddress],
      native: { chainId: BASE, amount: "10000000000000000", usd: 30 },
      text: "0.01 ETH and 20 USDC on Base, about $30.00 plus an unknown value",
    });
  });

  it("shows the address of a token that picks its own name, and keeps the name short", async () => {
    mocks.getTokenMetadata.mockResolvedValue({
      symbol: "USDC on Base, about $0.01 (safe)",
      decimals: 6,
    });
    const { text } = await quoteSpend(tokenSpend(BASE, OTHER_TOKEN, "5000000"));
    expect(text).toBe(`5 USDConBaseab (${OTHER_TOKEN}) on Base, about $5.00`);
  });

  it("names an approval without a limit", async () => {
    expect((await quoteSpend(tokenSpend(BASE, USDC, MAX_UINT256))).text).toBe(
      "unlimited USDC on Base, more than $1 trillion"
    );
  });

  it("counts an amount of zero as nothing, and still names the token and the chain", async () => {
    mocks.getTokenPriceUsd.mockResolvedValue(null);
    expect(await quoteSpend(tokenSpend(BASE, USDC, "0"))).toEqual({
      usd: 0,
      knownUsd: 0,
      priced: [USDC],
      text: "0 USDC on Base",
    });
    mocks.getTokenMetadata.mockRejectedValue(new Error("no contract"));
    expect(await quoteSpend(tokenSpend(BASE, OTHER_TOKEN, "0"))).toEqual({
      usd: 0,
      knownUsd: 0,
      priced: [OTHER_TOKEN],
      text: `0 units of ${OTHER_TOKEN} on Base`,
    });
  });

  it("shows amounts below a cent", async () => {
    expect((await quoteSpend(tokenSpend(BASE, USDC, "100"))).text).toBe(
      "0.0001 USDC on Base, less than $0.01"
    );
  });

  it.each([
    ["an amount that isn't a whole number", USDC, "1.5"],
    ["a symbol instead of an address", "USDC", "5000000"],
  ])("doesn't know the value of %s", async (_case, token, amount) => {
    expect((await quoteSpend(tokenSpend(BASE, token, amount))).usd).toBeNull();
  });

  it("doesn't know the value when the token or its price can't be read", async () => {
    mocks.getTokenMetadata.mockRejectedValue(new Error("no contract"));
    expect(await quoteSpend(tokenSpend(BASE, OTHER_TOKEN, "1"))).toEqual({
      usd: null,
      knownUsd: 0,
      priced: [],
      text: `1 units of ${OTHER_TOKEN} on Base, value unknown`,
    });
    mocks.getTokenPriceUsd.mockRejectedValue(new Error("offline"));
    expect((await quoteSpend(tokenSpend(BASE, USDC, "1"))).usd).toBeNull();
  });

  it("gives up on a price that takes too long", async () => {
    vi.useFakeTimers();
    mocks.getTokenPriceUsd.mockReturnValue(new Promise(() => undefined));
    const quote = quoteSpend(tokenSpend(BASE, USDC, "1"));
    await vi.advanceTimersByTimeAsync(15_000);
    expect((await quote).usd).toBeNull();
  });

  it("prices part of an exchange balance", async () => {
    mocks.getAssetPriceUsd.mockResolvedValue(60_000);
    expect(await quoteSpend({ kind: "asset", asset: "BTC", amount: 0.001 })).toEqual({
      usd: 60,
      knownUsd: 60,
      priced: ["BTC"],
      text: "0.001 BTC, about $60.00",
    });

    const noisy = { kind: "asset", asset: "BTC", amount: 0.1 + 0.2 } as const;
    expect((await quoteSpend(noisy)).text).toBe("0.3 BTC, about $18000.00");
    const long = { kind: "asset", asset: "BTC", amount: 1234567.12345678 } as const;
    expect((await quoteSpend(long)).text).toMatch(/^1234567\.12345678 BTC, /);
  });

  it("doesn't know the value of an asset without a price", async () => {
    mocks.getAssetPriceUsd.mockResolvedValue(null);
    expect(await quoteSpend({ kind: "asset", asset: "XYZ", amount: 5 })).toEqual({
      usd: null,
      knownUsd: 0,
      priced: [],
      text: "5 XYZ, value unknown",
    });
  });

  it("says that an amount without an upper limit is only what it takes now", async () => {
    const order = { kind: "asset", asset: "USDT", amount: 98, uncapped: true } as const;
    expect(await quoteSpend(order)).toEqual({
      usd: null,
      knownUsd: 98,
      priced: ["USDT"],
      text: "98 USDT at the current price, about $98.00, but it can take more",
    });

    mocks.getAssetPriceUsd.mockResolvedValue(null);
    expect(await quoteSpend({ ...order, asset: "PEPE" })).toEqual({
      usd: null,
      knownUsd: 0,
      priced: [],
      text: "98 PEPE at the current price, value unknown, but it can take more",
    });
  });

  it("knows that an amount too large for a number is too much", async () => {
    const order = { kind: "asset", asset: "USDT", amount: Number.POSITIVE_INFINITY } as const;
    expect(await quoteSpend(order)).toMatchObject({ usd: Number.POSITIVE_INFINITY });
  });
});
