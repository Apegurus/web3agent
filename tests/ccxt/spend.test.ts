import ccxt from "ccxt";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CcxtExchangeFactory } from "../../src/ccxt/factory.js";
import { getCcxtSpend } from "../../src/ccxt/spend.js";
import type { CcxtExchangeLike, CcxtTicker } from "../../src/ccxt/types.js";
import { NO_SPEND, UNKNOWN_SPEND } from "../../src/policy/spend.js";

const PERPETUAL = { base: "BTC", type: "swap", swap: true, contract: true };
const MARKETS = [
  { symbol: "BTC/USDT", id: "spot", base: "BTC", quote: "USDT", type: "spot", spot: true },
  { ...PERPETUAL, symbol: "BTC/USDT:USDT", id: "a", quote: "USDT", linear: true, contractSize: 1 },
  { ...PERPETUAL, symbol: "BTC/USDC:USDC", id: "b", quote: "USDC", linear: true, contractSize: 10 },
  { ...PERPETUAL, symbol: "BTC/EUR:EUR", id: "c", quote: "EUR", linear: true },
  {
    ...PERPETUAL,
    symbol: "ETH/USDT:USDT",
    id: "f",
    quote: "USDT",
    linear: true,
    contractSize: 0.1,
  },
  { ...PERPETUAL, symbol: "BTC/USD:BTC", id: "d", quote: "USD", linear: false, contractSize: 1 },
  {
    ...PERPETUAL,
    symbol: "BTC/USDT:USDT-270101-100-C",
    id: "e",
    quote: "USDT",
    type: "option",
    option: true,
    linear: true,
    contractSize: 1,
  },
];

/** A real ccxt exchange with made-up markets and prices, so nothing reaches the network. */
function createExchange(id: string, options: Record<string, unknown> = {}): CcxtExchangeLike {
  const Exchange = (ccxt as unknown as Record<string, new (config: object) => CcxtExchangeLike>)[
    id
  ];
  const exchange = new Exchange({ options });
  (exchange.setMarkets as (markets: unknown[]) => void)(MARKETS);
  exchange.fetchTicker = async () => ({ last: 100, ask: 110, bid: 90 });
  return exchange;
}

function price(
  method: string,
  args: unknown[],
  {
    exchange = createExchange("binance"),
    params,
  }: { exchange?: CcxtExchangeLike; params?: Record<string, unknown> } = {}
) {
  const factory = { getPrivateExchange: async () => exchange } as unknown as CcxtExchangeFactory;
  return getCcxtSpend({ account: "main", method, args, params }, factory);
}

const usdt = (amount: number) => ({ kind: "asset", asset: "USDT", amount });
/** A market buy pays whatever the sellers ask, so this is only an estimate. */
const aboutUsdt = (amount: number) => ({ ...usdt(amount), uncapped: true });

describe("getCcxtSpend", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(["cancelOrder", "cancelAllOrders", "setLeverage", "setMarginMode"])(
    "knows that %s spends nothing",
    async (method) => {
      expect(await price(method, ["1", "BTC/USDT"], { params: { any: 1 } })).toEqual(NO_SPEND);
    }
  );

  it.each([
    ["a limit buy at its price", ["BTC/USDT", "limit", "buy", 2, 50], usdt(100)],
    ["amounts and prices in text", ["BTC/USDT", "limit", "buy", "2", "50"], usdt(100)],
    ["a cheap limit sell at the market's price", ["BTC/USDT", "limit", "sell", 2, 0.01], usdt(220)],
    ["an expensive limit sell at its price", ["BTC/USDT", "limit", "sell", 2, 500], usdt(1000)],
    ["a market sell at the market's price", ["BTC/USDT", "market", "sell", 2], usdt(220)],
    ["a market buy as an estimate", ["BTC/USDT", "market", "buy", 2], aboutUsdt(220)],
    ["a market buy with a made-up price", ["BTC/USDT", "market", "buy", 2, 0.01], aboutUsdt(220)],
    ["a perpetual's market buy", ["BTC/USDT:USDT", "market", "buy", 2], aboutUsdt(220)],
    ["a limit order on an unknown side", ["BTC/USDT", "limit", "BUY", 2, 0.01], usdt(220)],
    ["a market order on an unknown side", ["BTC/USDT", "market", "BUY", 2], aboutUsdt(220)],
    ["a perpetual with one coin per contract", ["BTC/USDT:USDT", "limit", "buy", 2, 50], usdt(100)],
  ])("prices %s", async (_case, args, expected) => {
    expect(await price("createOrder", args)).toEqual(expected);
    // An edit names the order it replaces first
    expect(await price("editOrder", ["order-1", ...args])).toEqual(expected);
  });

  it("counts every coin of a contract", async () => {
    const usdc = (amount: number) => ({ kind: "asset", asset: "USDC", amount });
    const order = (...rest: unknown[]) => price("createOrder", ["BTC/USDC:USDC", ...rest]);
    expect(await order("limit", "buy", 2, 50)).toEqual(usdc(1000));
    expect(await order("market", "sell", 2)).toEqual(usdc(2200));
  });

  it.each([
    // Exchanges that count these in coins mean ten times as much
    ["contracts of a tenth of a coin", "ETH/USDT:USDT"],
    ["contracts of an unknown size", "BTC/EUR:EUR"],
    ["contracts settled in coins", "BTC/USD:BTC"],
    ["options", "BTC/USDT:USDT-270101-100-C"],
    ["a market it doesn't have", "NOPE/USDT"],
  ])("doesn't guess for %s", async (_case, symbol) => {
    expect(await price("createOrder", [symbol, "limit", "buy", 2, 50])).toEqual(UNKNOWN_SPEND);
  });

  it.each([
    ["no amount", ["BTC/USDT", "limit", "buy", undefined, 50]],
    ["a negative amount", ["BTC/USDT", "limit", "buy", -2, 50]],
    ["an endless amount", ["BTC/USDT", "limit", "buy", Number.POSITIVE_INFINITY, 50]],
    ["a list as amount", ["BTC/USDT", "limit", "buy", [2], 50]],
    ["no limit price", ["BTC/USDT", "limit", "buy", 2]],
    ["another order type", ["BTC/USDT", "stop_loss", "buy", 2, 50]],
  ])("doesn't guess for an order with %s", async (_case, args) => {
    expect(await price("createOrder", args)).toEqual(UNKNOWN_SPEND);
  });

  it.each([
    ["no prices", async () => ({})],
    ["a failing price request", async () => Promise.reject(new Error("down"))],
  ])("doesn't guess with %s", async (_case, fetchTicker) => {
    const exchange = createExchange("binance");
    exchange.fetchTicker = fetchTicker as () => Promise<CcxtTicker>;
    const order = ["BTC/USDT", "market", "sell", 2];
    expect(await price("createOrder", order, { exchange })).toEqual(UNKNOWN_SPEND);
  });

  it("stops waiting for an exchange that doesn't answer", async () => {
    vi.useFakeTimers();
    const exchange = createExchange("binance");
    exchange.fetchTicker = () => new Promise(() => undefined);
    const spend = price("createOrder", ["BTC/USDT", "market", "sell", 2], { exchange });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await spend).toEqual(UNKNOWN_SPEND);
  });

  describe("when the amount of a market buy may be money instead of coins", () => {
    const createOrder = (exchange: CcxtExchangeLike, type: string, side: string, limit?: number) =>
      price("createOrder", ["BTC/USDT", type, side, 2, limit], { exchange });

    it.each([
      ["bybit", {}],
      ["okx", {}],
      ["gate", { createMarketBuyOrderRequiresPrice: false }],
      ["gate", { createOrder: { createMarketBuyOrderRequiresPrice: false } }],
    ])("counts the coins on %s with the options %j if they cost more", async (id, options) => {
      const exchange = createExchange(id, options);
      expect(await createOrder(exchange, "market", "buy")).toEqual(aboutUsdt(220));

      // 2 can mean 2 USDT here, and two of these coins cost less
      exchange.fetchTicker = async () => ({ last: 0.9 });
      expect(await createOrder(exchange, "market", "buy")).toEqual(UNKNOWN_SPEND);
      expect(await createOrder(exchange, "market", "BUY")).toEqual(UNKNOWN_SPEND);
      expect(await createOrder(exchange, "market", "sell")).toEqual(usdt(1.8));
      expect(await createOrder(exchange, "limit", "buy", 0.5)).toEqual(usdt(1));
    });

    it("counts cheap coins on exchanges that always mean coins", async () => {
      const exchange = createExchange("binance");
      exchange.fetchTicker = async () => ({ last: 0.9 });
      expect(await createOrder(exchange, "market", "buy")).toEqual(aboutUsdt(1.8));
    });

    it("counts cheap perpetuals, which are never bought with an amount of money", async () => {
      const exchange = createExchange("bybit");
      exchange.fetchTicker = async () => ({ last: 0.9 });
      const order = ["BTC/USDT:USDT", "market", "buy", 2];
      expect(await price("createOrder", order, { exchange })).toEqual(aboutUsdt(1.8));
    });

    it.each(["luno", "coinmate"])("doesn't guess on %s, which always means money", async (id) => {
      const exchange = createExchange(id);
      expect(await createOrder(exchange, "market", "buy")).toEqual(UNKNOWN_SPEND);
      expect(await createOrder(exchange, "market", "sell")).toEqual(usdt(220));
      expect(await createOrder(exchange, "limit", "buy", 50)).toEqual(usdt(100));
    });
  });

  it("prices withdrawals and transfers by their asset", async () => {
    expect(await price("withdraw", ["USDT", 25, "0xabc"])).toEqual(usdt(25));
    expect(await price("transfer", ["USDT", "25", "spot", "swap"])).toEqual(usdt(25));
    expect(await price("withdraw", ["USDT", "all", "0xabc"])).toEqual(UNKNOWN_SPEND);
  });

  it("trusts only settings that can't raise the cost", async () => {
    const buy = ["BTC/USDT", "limit", "buy", 2, 50];
    const harmless = {
      ...{ clientOrderId: "1", postOnly: true, reduceOnly: true, timeInForce: "GTC" },
      ...{
        hedged: true,
        marginMode: "cross",
        positionSide: "LONG",
        posSide: "long",
        tdMode: "cross",
      },
    };
    expect(await price("createOrder", buy, { params: harmless })).toEqual(usdt(100));
    expect(await price("createOrder", [...buy, harmless])).toEqual(usdt(100));
    expect(await price("withdraw", ["USDT", 25, "0xabc"], { params: { network: "ETH" } })).toEqual(
      usdt(25)
    );

    // ccxt lets these replace the amount
    expect(await price("createOrder", buy, { params: { quantity: 900 } })).toEqual(UNKNOWN_SPEND);
    expect(await price("createOrder", [...buy, { cost: 900 }])).toEqual(UNKNOWN_SPEND);
    const withdrawal = ["USDT", 25, "0xabc", undefined, { amount: 900 }];
    expect(await price("withdraw", withdrawal)).toEqual(UNKNOWN_SPEND);
  });

  it.each(["stopLossPrice", "stopPrice", "takeProfitPrice", "triggerPrice"])(
    "counts the price that starts a waiting order (%s) if it is higher",
    async (setting) => {
      const order = (type: string, side: string, limit: number | null, trigger: unknown) =>
        price("createOrder", ["BTC/USDT", type, side, 2, limit], {
          params: { [setting]: trigger },
        });
      expect(await order("market", "buy", null, 150)).toEqual(aboutUsdt(300));
      expect(await order("market", "sell", null, "150")).toEqual(usdt(300));
      expect(await order("market", "sell", null, 50)).toEqual(usdt(220));
      expect(await order("limit", "sell", 120, 150)).toEqual(usdt(300));
      // The limit still caps what a buy costs
      expect(await order("limit", "buy", 120, 150)).toEqual(usdt(240));
    }
  );

  it("doesn't guess for an exchange's own endpoints", async () => {
    const params = { symbol: "BTCUSDT", quantity: 1 };
    expect(await price("privatePostOrder", [], { params })).toEqual(UNKNOWN_SPEND);
    expect(await price("sapiPrivatePostAssetTransfer", [{ amount: "100" }])).toEqual(UNKNOWN_SPEND);
    expect(await price("privatePostClosePositions", [])).toEqual(UNKNOWN_SPEND);
  });
});
