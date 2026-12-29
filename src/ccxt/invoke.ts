import type {
  CcxtInvocationResult,
  CcxtPrivateReadInput,
  CcxtPrivateWriteInput,
  CcxtPublicCallInput,
} from "../api/types.js";
import { isPlainObject } from "../utils/type-guards.js";
import { isMethodAllowedForTool } from "./classification.js";
import type { CcxtExchangeFactory } from "./factory.js";
import type { CcxtExchangeLike } from "./types.js";

/** Prevents circular call when the invoked method IS loadMarkets. */
function resolveLoadMarkets(method: string, loadMarkets: boolean | undefined): boolean | undefined {
  return method === "loadMarkets" ? false : loadMarkets;
}

/** How many arguments ccxt expects before the settings (its `params`). Other methods expect none. */
const ARGS_BEFORE_SETTINGS: Record<string, number> = {
  cancelAllOrders: 1,
  cancelOrder: 2,
  createOrder: 5,
  editOrder: 6,
  fetchBidsAsks: 1,
  fetchBorrowInterest: 4,
  fetchBorrowRate: 2,
  fetchBorrowRateHistory: 3,
  fetchClosedOrders: 3,
  fetchDeposits: 3,
  fetchFundingRate: 1,
  fetchFundingRateHistory: 3,
  fetchFundingRates: 1,
  fetchL2OrderBook: 2,
  fetchLedger: 3,
  fetchLeverage: 1,
  fetchLiquidations: 3,
  fetchMarginMode: 1,
  fetchMarginModes: 1,
  fetchMarkPrice: 1,
  fetchMarkPrices: 1,
  fetchMyLiquidations: 3,
  fetchMyTrades: 3,
  fetchOHLCV: 4,
  fetchOpenInterest: 1,
  fetchOpenInterestHistory: 4,
  fetchOpenOrders: 3,
  fetchOrder: 2,
  fetchOrderBook: 2,
  fetchOrders: 3,
  fetchPosition: 1,
  fetchPositions: 1,
  fetchTicker: 1,
  fetchTickers: 1,
  fetchTrades: 3,
  fetchTradingFee: 1,
  fetchTransactions: 3,
  fetchTransfers: 3,
  fetchWithdrawals: 3,
  loadMarkets: 1,
  setLeverage: 2,
  setMarginMode: 2,
  transfer: 4,
  withdraw: 4,
};

/**
 * The arguments as ccxt expects them. JSON has no undefined, so null stands for one that is left
 * out. Settings go to their own place: anywhere else, some exchanges drop them without an error.
 */
export function buildMethodArgs(
  method: string,
  args: unknown[] | undefined,
  params: Record<string, unknown> | undefined
): unknown[] {
  const values = (args ?? []).map((value) => value ?? undefined);
  const last = values.at(-1);
  const settings = isPlainObject(last) ? { ...last, ...params } : params;
  if (isPlainObject(last)) values.pop();
  if (!settings) return values;
  while (values.length < (ARGS_BEFORE_SETTINGS[method] ?? 0)) values.push(undefined);
  return [...values, settings];
}

async function callExchangeMethod(
  exchange: CcxtExchangeLike,
  method: string,
  args: unknown[] | undefined,
  params: Record<string, unknown> | undefined
): Promise<unknown> {
  const candidate = exchange[method];
  if (typeof candidate !== "function") {
    throw new Error(`Exchange ${exchange.id} does not implement method ${method}`);
  }

  return await candidate.apply(exchange, buildMethodArgs(method, args, params));
}

export function assertAllowedMethod(
  toolName: "ccxt_public_call" | "ccxt_private_read" | "ccxt_private_write",
  method: string
): void {
  if (!isMethodAllowedForTool(toolName, method)) {
    throw new Error(`Method ${method} is not allowed for ${toolName}`);
  }
}

export async function invokeCcxtPublicCall(
  input: CcxtPublicCallInput,
  factory: CcxtExchangeFactory
): Promise<CcxtInvocationResult> {
  assertAllowedMethod("ccxt_public_call", input.method);

  const exchange = await factory.getPublicExchange({
    exchangeId: input.exchange,
    marketType: input.marketType,
    sandbox: input.sandbox,
    loadMarkets: resolveLoadMarkets(input.method, input.loadMarkets),
    reloadMarkets: input.reloadMarkets,
  });
  const result = await callExchangeMethod(exchange, input.method, input.args, input.params);

  return {
    exchangeId: exchange.id,
    method: input.method,
    classification: "public",
    result,
  };
}

export async function invokeCcxtPrivateRead(
  input: CcxtPrivateReadInput,
  factory: CcxtExchangeFactory
): Promise<CcxtInvocationResult> {
  assertAllowedMethod("ccxt_private_read", input.method);

  const exchange = await factory.getPrivateExchange({
    accountName: input.account,
    loadMarkets: resolveLoadMarkets(input.method, input.loadMarkets),
    reloadMarkets: input.reloadMarkets,
  });
  const result = await callExchangeMethod(exchange, input.method, input.args, input.params);

  return {
    account: input.account,
    exchangeId: exchange.id,
    method: input.method,
    classification: "private_read",
    result,
  };
}

export async function invokeCcxtPrivateWrite(
  input: CcxtPrivateWriteInput,
  factory: CcxtExchangeFactory
): Promise<CcxtInvocationResult> {
  assertAllowedMethod("ccxt_private_write", input.method);

  const exchange = await factory.getPrivateExchange({
    accountName: input.account,
    loadMarkets: resolveLoadMarkets(input.method, input.loadMarkets),
    reloadMarkets: input.reloadMarkets,
  });
  const result = await callExchangeMethod(exchange, input.method, input.args, input.params);

  return {
    account: input.account,
    exchangeId: exchange.id,
    method: input.method,
    classification: "private_write",
    result,
  };
}
