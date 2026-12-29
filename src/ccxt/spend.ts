import type { CcxtPrivateWriteInput } from "../api/types.js";
import { NO_SPEND, type Spend, UNKNOWN_SPEND } from "../policy/spend.js";
import { withTimeout } from "../utils/timeout.js";
import { isPlainObject } from "../utils/type-guards.js";
import type { CcxtExchangeFactory } from "./factory.js";
import { buildMethodArgs } from "./invoke.js";
import type { CcxtExchangeLike, CcxtMarket } from "./types.js";

const MARKET_DATA_TIMEOUT_MS = 15_000;

/** These change orders or settings, but take no money out of the account. */
const FREE_METHODS = new Set(["cancelOrder", "cancelAllOrders", "setLeverage", "setMarginMode"]);

/** Settings that can't make a write cost more. ccxt lets most others replace the amount. */
const HARMLESS_SETTINGS = new Set([
  "clientOrderId",
  "hedged",
  "marginMode",
  "network",
  "posSide",
  "positionSide",
  "postOnly",
  "reduceOnly",
  "tdMode",
  "timeInForce",
]);

/** An order with one of these waits, and trades around that price later. */
const TRIGGER_PRICES = ["stopLossPrice", "stopPrice", "takeProfitPrice", "triggerPrice"];

/** These read the amount of a market buy as money, and ccxt has no option that says so. */
const MONEY_AMOUNT_EXCHANGES = new Set(["coinmate", "luno"]);

/** ccxt takes numbers and numbers in text. */
function toPositive(value: unknown): number | undefined {
  const number = typeof value === "string" ? Number(value) : value;
  return typeof number === "number" && Number.isFinite(number) && number > 0 ? number : undefined;
}

/** The highest of these prices, or 0 when none is one. */
function getHighest(prices: unknown[]): number {
  return Math.max(...prices.map((price) => toPositive(price) ?? 0));
}

function assetSpend(asset: unknown, amount: number | undefined): Spend {
  return typeof asset === "string" && amount ? { kind: "asset", asset, amount } : UNKNOWN_SPEND;
}

function isUnderstood(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return true;
  return (
    isPlainObject(value) &&
    Object.keys(value).every((key) => HARMLESS_SETTINGS.has(key) || TRIGGER_PRICES.includes(key))
  );
}

/** The coins in one unit of an order's amount, or undefined when nobody can say. */
function getCoinsPerUnit(market: CcxtMarket): number | undefined {
  if (market.spot) return 1;
  // Most exchanges count derivatives in contracts, some in coins. When a contract has one coin or
  // more, contracts are the larger reading, and counting too much is safe.
  const { contractSize = 0 } = market;
  return market.linear && !market.option && contractSize >= 1 ? contractSize : undefined;
}

/**
 * Some exchanges read the amount of a spot market buy as money to spend instead of coins to buy.
 * Where that depends on the account, the coins cost at least as much if one is worth 1 or more.
 */
function mayCostMoreThanCoins(exchange: CcxtExchangeLike, coinPrice: number): boolean {
  if (MONEY_AMOUNT_EXCHANGES.has(exchange.id)) return true;
  const requiresPrice = exchange.handleOption?.(
    "createOrder",
    "createMarketBuyOrderRequiresPrice",
    true
  );
  return requiresPrice === false && coinPrice < 1;
}

async function getOrderSpend(
  exchange: CcxtExchangeLike,
  [symbol, type, side, rawAmount, rawPrice, settings]: unknown[]
): Promise<Spend> {
  const amount = toPositive(rawAmount);
  const price = toPositive(rawPrice);
  if (!amount || (type !== "market" && !(type === "limit" && price))) return UNKNOWN_SPEND;

  const market = exchange.market?.(String(symbol));
  const coinsPerUnit = market && getCoinsPerUnit(market);
  if (!market || !coinsPerUnit) return UNKNOWN_SPEND;
  const coins = amount * coinsPerUnit;

  // A limit buy never costs more than its price. Everything else trades at the market's price.
  if (type === "limit" && side === "buy" && price) return assetSpend(market.quote, coins * price);

  const ticker = await exchange.fetchTicker?.(String(symbol));
  const marketPrice = getHighest([ticker?.last, ticker?.ask, ticker?.bid]);
  if (!marketPrice) return UNKNOWN_SPEND;
  const triggers = isPlainObject(settings) ? TRIGGER_PRICES.map((key) => settings[key]) : [];
  const coinPrice = getHighest([marketPrice, price, ...triggers]);
  const spotMarketBuy = market.spot && type === "market" && side !== "sell";
  if (spotMarketBuy && mayCostMoreThanCoins(exchange, coinPrice)) return UNKNOWN_SPEND;
  const spend = assetSpend(market.quote, coins * coinPrice);
  // A market buy pays whatever the sellers ask, and nobody knows that before it is filled.
  const uncapped = type === "market" && side !== "sell";
  return uncapped && spend.kind === "asset" ? { ...spend, uncapped } : spend;
}

/** What a private write takes out of the exchange account. */
export async function getCcxtSpend(
  { account, method, args, params }: CcxtPrivateWriteInput,
  factory: CcxtExchangeFactory
): Promise<Spend> {
  if (FREE_METHODS.has(method)) return NO_SPEND;
  const values = buildMethodArgs(method, args, params);
  if (!values.every(isUnderstood)) return UNKNOWN_SPEND;
  if (method === "withdraw" || method === "transfer") {
    return assetSpend(values[0], toPositive(values[1]));
  }
  if (method !== "createOrder" && method !== "editOrder") return UNKNOWN_SPEND;

  // editOrder starts with the ID of the order it replaces
  const order = method === "editOrder" ? values.slice(1) : values;
  try {
    const spend = factory
      .getPrivateExchange({ accountName: account })
      .then((exchange) => getOrderSpend(exchange, order));
    return await withTimeout(spend, MARKET_DATA_TIMEOUT_MS, "Pricing an order");
  } catch (e: unknown) {
    process.stderr.write(`[ccxt] Could not price an order: ${e}\n`);
    return UNKNOWN_SPEND;
  }
}
