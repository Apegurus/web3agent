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
  /** What the node answers for a change from one amount to another. The usual answer is "true". */
  answerChange?: () => Hex;
  /** Fails every approval of an amount. */
  failure?: "on chain" | "before it is sent";
}

const encodeAnswer = (result: boolean) =>
  encodeFunctionResult({ abi: erc20Abi, functionName: "approve", result });

const failWith = (message: string, code: number) => () => {
  throw Object.assign(new Error(message), { code });
};
/** USDT on Ethereum refuses to change an allowance that isn't zero. */
const refuse = failWith("execution reverted", 3);

/** A token contract that viem's real client talks to. Returns the approvals it gets. */
function createToken(token: TokenRules): { spender: Hex; amount: bigint }[] {
  const approvals: { spender: Hex; amount: bigint }[] = [];
  mocks.request.mockImplementation(async ({ method, params }) => {
    if (method === "eth_blockNumber") return "0x10";
    if (method === "eth_getTransactionReceipt") {
      const status = token.failure === "on chain" ? "0x0" : "0x1";
      return { status, blockNumber: "0x10", transactionHash: HASH };
    }
    if (method !== "eth_call") throw new Error(`Unexpected request: ${method}`);
    const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data: params[0].data });
    if (functionName === "allowance") {
      return encodeFunctionResult({ abi: erc20Abi, functionName, result: token.allowance });
    }
    const isChange = token.allowance > 0n && args?.[1] !== 0n;
    return isChange && token.answerChange ? token.answerChange() : encodeAnswer(true);
  });
  mocks.writeContract.mockImplementation(async ({ address, functionName, args }) => {
    expect({ address, functionName }).toEqual({ address: TOKEN, functionName: "approve" });
    const [spender, amount] = args;
    if (amount > 0n && token.failure === "before it is sent") throw new Error("no gas");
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
    createToken({ allowance: 0n, failure: "on chain" });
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

  it.each([
    ["refuses a change", refuse, [0n, 900n]],
    ["answers a change with no", () => encodeAnswer(false), [0n, 900n]],
    ["answers a change with nothing", () => "0x" as const, [900n]],
  ])(
    "starts from zero only if it has to, when a token %s",
    async (_case, answerChange, amounts) => {
      const approvals = createToken({ allowance: 400n, answerChange });
      expect((await executeSpotOrderNow(order)).isError).toBe(false);
      expect(approvals).toEqual(amounts.map((amount) => ({ spender, amount })));
    }
  );

  it("stays as it is when the node can't say what the token does", async () => {
    const answerChange = failWith("offline", 4900);
    const approvals = createToken({ allowance: 400n, answerChange });
    expect((await executeSpotOrderNow(order)).isError).toBe(true);
    expect(approvals).toEqual([]);
    expect(mocks.submitSpotOrder).not.toHaveBeenCalled();
  });

  it("says what open orders need when it is zero and can't be raised", async () => {
    createToken({ allowance: 400n, answerChange: refuse, failure: "before it is sent" });
    expect((await executeSpotOrderNow(order)).structuredContent).toMatchObject({
      error: { message: expect.stringMatching(/was set to 0 .* still open need 400 .*no gas/) },
    });
    expect(mocks.submitSpotOrder).not.toHaveBeenCalled();
  });

  it("stays as it is when the order can't be signed", async () => {
    const signTypedData = vi.fn().mockRejectedValue(new Error("locked"));
    mocks.getActiveAccount.mockReturnValue({ ...account, signTypedData });
    const approvals = createToken({ allowance: 400n });
    expect((await executeSpotOrderNow(order)).isError).toBe(true);
    expect(signTypedData).toHaveBeenCalledOnce();
    expect(approvals).toEqual([]);
  });

  it("needs no change when it is unlimited", async () => {
    const approvals = createToken({ allowance: maxUint256 });
    expect((await executeSpotOrderNow(order)).isError).toBe(false);
    expect(approvals).toEqual([]);
  });

  it("has to be in place before the order is sent", async () => {
    createToken({ allowance: 0n, failure: "on chain" });
    const result = await executeSpotOrderNow(order);
    expect(result.structuredContent).toMatchObject({
      error: { code: "ORBS_ORDER_ERROR", message: `Error: Approval transaction ${HASH} failed` },
    });
    expect(mocks.submitSpotOrder).not.toHaveBeenCalled();
  });
});
