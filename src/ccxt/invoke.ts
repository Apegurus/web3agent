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

/** How many arguments ccxt expects before the settings (its `params`) of a write. */
const ARGS_BEFORE_SETTINGS: Record<string, number> = {
  cancelAllOrders: 1,
  cancelOrder: 2,
  createOrder: 5,
  editOrder: 6,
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
