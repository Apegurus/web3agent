import {
  type Hex,
  custom,
  decodeFunctionData,
  encodeFunctionResult,
  erc20Abi,
  maxUint256,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  writeContract: vi.fn(),
  submitSpotOrder: vi.fn(),
  getActiveAccount: vi.fn(),
}));

vi.mock("../../../src/config/env.js", () => ({
  getConfig: () => ({ chainId: 8453 }),
  tryGetConfig: () => ({ chainId: 8453 }),
}));
vi.mock("../../../src/config/wallet-factory.js", () => ({
  getTransportForChain: () => custom({ request: mocks.request }),
  createWalletClientForChain: () => ({ writeContract: mocks.writeContract }),
}));
vi.mock("../../../src/wallet/persistence.js", () => ({ getActiveAccount: mocks.getActiveAccount }));
vi.mock("../../../src/orbs/spot-client.js", () => ({ submitSpotOrder: mocks.submitSpotOrder }));

import { PERMIT2_ADDRESS, prepareSwap } from "../../../src/orbs/liquidity-hub.js";
import { getSpotContracts } from "../../../src/orbs/spot-config.js";
import { executeSpotOrderNow } from "../../../src/tools/orbs/orders.js";

const TOKEN = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const WETH = "0x4200000000000000000000000000000000000006";
const HASH = `0x${"12".repeat(32)}`;
const account = privateKeyToAccount(`0x${"a".repeat(64)}`);

interface TokenRules {
  allowance: bigint;
  /** USDT on Ethereum refuses to change an allowance that isn't zero. */
  onlyFromZero?: boolean;
  reverts?: boolean;
}

/** A token contract that viem's real client talks to. Returns the approvals it gets. */
function createToken(token: TokenRules): { spender: Hex; amount: bigint }[] {
  const approvals: { spender: Hex; amount: bigint }[] = [];
  mocks.request.mockImplementation(async ({ method, params }) => {
    if (method === "eth_blockNumber") return "0x10";
    if (method === "eth_getTransactionReceipt") {
      return { status: token.reverts ? "0x0" : "0x1", blockNumber: "0x10", transactionHash: HASH };
    }
    if (method !== "eth_call") throw new Error(`Unexpected request: ${method}`);
    const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data: params[0].data });
    if (functionName === "allowance") {
      return encodeFunctionResult({ abi: erc20Abi, functionName, result: token.allowance });
    }
    if (token.onlyFromZero && token.allowance > 0n && args?.[1] !== 0n) throw new Error("reverted");
    return encodeFunctionResult({ abi: erc20Abi, functionName: "approve", result: true });
  });
  mocks.writeContract.mockImplementation(async ({ address, functionName, args }) => {
    expect({ address, functionName }).toEqual({ address: TOKEN, functionName: "approve" });
    const [spender, amount] = args;
    approvals.push({ spender, amount });
    token.allowance = amount;
    return HASH;
  });
  return approvals;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getActiveAccount.mockReturnValue(account);
  mocks.submitSpotOrder.mockResolvedValue({ ok: true, status: 200, response: { hash: "0x1" } });
});

describe("the allowance for an Orbs swap", () => {
  const prepare = () => prepareSwap({ chainId: 8453, fromToken: TOKEN, inAmount: "500", account });

  it.each([
    { allowance: 0n, amount: 500n },
    { allowance: 400n, amount: 900n },
  ])("adds exactly this swap to $allowance", async ({ allowance, amount }) => {
    const approvals = createToken({ allowance });
    await prepare();
    expect(approvals).toEqual([{ spender: PERMIT2_ADDRESS, amount }]);
  });

  it.each([maxUint256, maxUint256 - 500n, 2n ** 96n - 1n])(
    "stays as it is when it has no limit (%d)",
    async (allowance) => {
      const approvals = createToken({ allowance });
      await prepare();
      expect(approvals).toEqual([]);
    }
  );

  it("covers two swaps at the same time", async () => {
    const approvals = createToken({ allowance: 0n });
    await Promise.all([prepare(), prepare()]);
    expect(approvals.map(({ amount }) => amount)).toEqual([500n, 1000n]);
  });

  it("can still be changed after an approval that failed", async () => {
    createToken({ allowance: 0n, reverts: true });
    await expect(prepare()).rejects.toThrow(`${HASH} failed`);
    const approvals = createToken({ allowance: 0n });
    await prepare();
    expect(approvals).toHaveLength(1);
  });
});

describe("the allowance for an Orbs order", () => {
  const order = { chainId: 8453, fromToken: TOKEN, toToken: WETH, fromAmount: "500" };
  const spender = getSpotContracts().repermit;

  it.each([
    ["one trade", order, 500n],
    ["several trades", { ...order, fromMaxAmount: "1500", epoch: 60 }, 1500n],
    ["a split order", { ...order, chunks: 5, fillDelay: 60 }, 500n],
    ["a limit order", { ...order, toMinAmount: "1" }, 500n],
  ])("covers exactly %s", async (_case, params, amount) => {
    const approvals = createToken({ allowance: 0n });
    expect((await executeSpotOrderNow(params)).isError).toBe(false);
    expect(approvals).toEqual([{ spender, amount }]);
    const [{ order: signed }] = mocks.submitSpotOrder.mock.calls[0];
    expect(BigInt(signed.witness.input.maxAmount)).toBe(amount);
  });

  it("leaves enough for the orders that are still open", async () => {
    const approvals = createToken({ allowance: 400n });
    await executeSpotOrderNow(order);
    expect(approvals).toEqual([{ spender, amount: 900n }]);
  });

  it("starts from zero for a token that needs it", async () => {
    const approvals = createToken({ allowance: 400n, onlyFromZero: true });
    expect((await executeSpotOrderNow(order)).isError).toBe(false);
    expect(approvals).toEqual([
      { spender, amount: 0n },
      { spender, amount: 900n },
    ]);
  });

  it("needs no change when it is unlimited", async () => {
    const approvals = createToken({ allowance: maxUint256 });
    expect((await executeSpotOrderNow(order)).isError).toBe(false);
    expect(approvals).toEqual([]);
  });

  it("has to be in place before the order is sent", async () => {
    createToken({ allowance: 0n, reverts: true });
    const result = await executeSpotOrderNow(order);
    expect(result.structuredContent).toMatchObject({
      error: { code: "ORBS_ORDER_ERROR", message: expect.stringContaining(`${HASH} failed`) },
    });
    expect(mocks.submitSpotOrder).not.toHaveBeenCalled();
  });
});
