import ccxt from "ccxt";
import { describe, expect, it } from "vitest";
import { classifyCcxtMethod } from "../../src/ccxt/classification.js";
import type { CcxtExchangeFactory } from "../../src/ccxt/factory.js";
import { buildMethodArgs, invokeCcxtPrivateWrite } from "../../src/ccxt/invoke.js";
import type { CcxtExchangeLike } from "../../src/ccxt/types.js";

const MARKET = {
  ...{ id: "BTC-USDT-SWAP", symbol: "BTC/USDT:USDT", type: "swap", swap: true, contract: true },
  ...{ base: "BTC", quote: "USDT", settle: "USDT", linear: true, contractSize: 0.01, active: true },
  precision: { amount: 0.01, price: 0.1 },
};

/** Runs a write on a real ccxt exchange that records the request instead of sending it. */
async function getRequest(
  method: string,
  args: unknown[],
  params?: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const Okx = (ccxt as unknown as { okx: new (config: object) => CcxtExchangeLike }).okx;
  const exchange = new Okx({ apiKey: "key", secret: "secret", password: "password" });
  (exchange.setMarkets as (markets: unknown[]) => void)([MARKET]);
  let request = "[{}]";
  exchange.fetch = async (_url: string, _method: string, _headers: unknown, body: string) => {
    request = body;
    throw new Error("not sent");
  };
  const factory = { getPrivateExchange: async () => exchange } as unknown as CcxtExchangeFactory;
  await expect(
    invokeCcxtPrivateWrite({ account: "main", method, args, params }, factory)
  ).rejects.toThrow("not sent");
  const parsed = JSON.parse(request);
  return Array.isArray(parsed) ? parsed[0] : parsed;
}

describe("the arguments of an exchange write", () => {
  const order = ["BTC/USDT:USDT", "market", "sell", 2];
  const settings = { reduceOnly: true, clientOrderId: "mine" };

  it.each([
    ["apart from the arguments", order, settings],
    ["apart, with null for the price", [...order, null], settings],
    ["at the end of the arguments", [...order, settings], undefined],
    ["in both places", [...order, { reduceOnly: true }], { clientOrderId: "mine" }],
  ])("reach the exchange with settings given %s", async (_case, args, params) => {
    expect(await getRequest("createOrder", args, params)).toMatchObject({
      instId: "BTC-USDT-SWAP",
      sz: "2",
      reduceOnly: true,
      clOrdId: "mine",
    });
  });

  it("put the settings where every exchange of the installed ccxt looks for them", () => {
    const library = ccxt as unknown as Record<string, { prototype: Record<string, unknown> }>;
    const misplaced: string[] = [];
    const compared = new Set<string>();
    for (const id of ["Exchange", ...ccxt.exchanges]) {
      const { prototype } = library[id];
      for (const method of Object.getOwnPropertyNames(prototype)) {
        if (classifyCcxtMethod(method) === "deny") continue;
        const [, signature = ""] = /\(([^)]*)\)/.exec(String(prototype[method])) ?? [];
        const names = signature.split(",").map((parameter) => parameter.trim().split(" ")[0]);
        const position = buildMethodArgs(method, [], { any: 1 }).length - 1;
        if (position !== names.indexOf("params")) misplaced.push(`${id}.${method}`);
        compared.add(method);
      }
    }
    expect(misplaced).toEqual([]);
    // All methods web3agent allows by name, except two that this ccxt doesn't have
    expect(compared.size).toBeGreaterThan(48);
  });

  it("stay as they are without settings, except that null means left out", () => {
    expect(buildMethodArgs("fetchOHLCV", ["BTC/USDT", "1h", null, 50], undefined)).toEqual([
      ...["BTC/USDT", "1h", undefined, 50],
    ]);
    expect(buildMethodArgs("fetchTickers", [["BTC/USDT"]], undefined)).toEqual([["BTC/USDT"]]);
    expect(buildMethodArgs("fetchBalance", undefined, undefined)).toEqual([]);
    expect(buildMethodArgs("privatePostOrder", undefined, { a: 1 })).toEqual([{ a: 1 }]);
  });
});
