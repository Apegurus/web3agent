import {
  type Hex,
  custom,
  decodeFunctionData,
  encodeFunctionResult,
  erc20Abi,
  maxUint256,
  toHex,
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
  /** What the token answers when an allowance goes from one amount to another. Usually "true". */
  answerChange?: () => Hex;
  /** Fails every approval of an amount. */
  failure?: "before it is sent" | "on chain" | "without an error";
  /** Doesn't even let an allowance go to zero, and doesn't say so. */
  refusesReset?: boolean;
  /** What an open order takes in the block of an approval. */
  filled?: bigint;
  /** How often a node is asked for the block of an approval and doesn't know it yet. */
  unknownBlocks?: number;
  /** How long the server is silent about the block of an approval before the request fails. */
  silence?: number;
}

const encodeAnswer = (result: boolean) =>
  encodeFunctionResult({ abi: erc20Abi, functionName: "approve", result });

const failWith = (message: string, code: number) => () => {
  throw Object.assign(new Error(message), { code });
};
/** USDT on Ethereum refuses to change an allowance that isn't zero. */
const refuse = failWith("execution reverted", 3);

/** The chain goes on from test to test. Every approval gets a block of its own. */
let newestBlock = 16n;

/** A token contract that viem's real client talks to. Returns the approvals it gets. */
function createToken(token: TokenRules): { spender: Hex; amount: bigint }[] {
  const approvals: { spender: Hex; amount: bigint }[] = [];
  let allowanceBefore = token.allowance;
  newestBlock += 1n;
  const approve = (allowance: bigint, amount: bigint) =>
    allowance > 0n && amount > 0n && token.answerChange ? token.answerChange() : encodeAnswer(true);

  mocks.request.mockImplementation(async ({ method, params }) => {
    // Whatever isn't about a certain block comes from a node that lags one behind
    if (method === "eth_blockNumber") return toHex(newestBlock - 1n);
    if (method === "eth_getTransactionReceipt") {
      const status = token.failure === "on chain" ? "0x0" : "0x1";
      return { status, blockNumber: toHex(newestBlock), transactionHash: HASH };
    }
    if (method !== "eth_call") throw new Error(`Unexpected request: ${method}`);

    const isNewest = params[1] === toHex(newestBlock);
    if (isNewest && token.unknownBlocks) {
      token.unknownBlocks -= 1;
      return failWith("header not found", -32_000)();
    }
    if (isNewest && token.silence) {
      await new Promise((resolve) => setTimeout(resolve, token.silence));
      throw new Error("The request took too long");
    }
    const allowance = isNewest ? token.allowance : allowanceBefore;
    const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data: params[0].data });
    if (functionName === "approve") return approve(allowance, args[1]);
    return encodeFunctionResult({ abi: erc20Abi, functionName: "allowance", result: allowance });
  });
  mocks.writeContract.mockImplementation(async ({ address, functionName, args }) => {
    expect({ address, functionName }).toEqual({ address: TOKEN, functionName: "approve" });
    const [spender, amount] = args;
    if (amount > 0n && token.failure === "before it is sent") throw new Error("no gas");
    const isRefused = approve(token.allowance, amount) === encodeAnswer(false);
    approvals.push({ spender, amount });
    newestBlock += 1n;
    allowanceBefore = token.allowance;
    const isChanged = amount === 0n ? !token.refusesReset : !isRefused && !token.failure;
    if (isChanged) token.allowance = amount;
    if (token.allowance > 0n) token.allowance -= token.filled ?? 0n;
    return HASH;
  });
  return approvals;
}

/** Lets a minute pass at once, for the retries. */
async function withoutWaiting<T>(run: () => Promise<T>): Promise<T> {
  vi.useFakeTimers();
  const [result] = await Promise.allSettled([run(), vi.advanceTimersByTimeAsync(60_000)]);
  vi.useRealTimers();
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getActiveAccount.mockReturnValue(account);
  mocks.submitSpotOrder.mockResolvedValue({ ok: true, status: 200, response: { hash: "0x1" } });
});

describe("the allowance for an Orbs swap", () => {
  const prepareAll = (...amounts: string[]) =>
    withoutWaiting(() =>
      Promise.all(
        amounts.map((inAmount) =>
          prepareSwap({ chainId: 8453, fromToken: TOKEN, inAmount, account })
        )
      )
    );

  it.each([
    { allowance: 0n, amount: 500n },
    { allowance: 400n, amount: 900n },
  ])("adds exactly this swap to $allowance", async ({ allowance, amount }) => {
    const approvals = createToken({ allowance });
    await prepareAll("500");
    expect(approvals).toEqual([{ spender: PERMIT2_ADDRESS, amount }]);
  });

  it.each([maxUint256, maxUint256 - 500n, 2n ** 96n - 1n])(
    "stays as it is when it has no limit (%d)",
    async (allowance) => {
      const approvals = createToken({ allowance });
      await prepareAll("500");
      expect(approvals).toEqual([]);
    }
  );

  it("stays as it is when there is nothing to swap", async () => {
    const approvals = createToken({ allowance: 400n });
    await prepareAll("0");
    expect(approvals).toEqual([]);
  });

  it.each([
    ["any token", undefined, [500n, 1000n]],
    ["a token that only changes it from zero", refuse, [500n, 0n, 1000n]],
  ])("covers two swaps of %s at the same time", async (_case, answerChange, amounts) => {
    const approvals = createToken({ allowance: 0n, answerChange });
    await prepareAll("500", "500");
    expect(approvals.map(({ amount }) => amount)).toEqual(amounts);
  });

  it("can still be changed after an approval that failed", async () => {
    createToken({ allowance: 0n, failure: "on chain" });
    await expect(prepareAll("500")).rejects.toThrow(`${HASH} failed`);
    const approvals = createToken({ allowance: 0n });
    await prepareAll("500");
    expect(approvals).toHaveLength(1);
  });
});

describe("the allowance for an Orbs order", () => {
  const order = { chainId: 8453, fromToken: TOKEN, toToken: WETH, fromAmount: "500" };
  const spender = getSpotContracts().repermit;
  const place = (params: Record<string, unknown> = order) =>
    withoutWaiting(() => executeSpotOrderNow(params));

  it.each([
    ["one trade", order, 500n],
    ["several trades", { ...order, fromMaxAmount: "1500", epoch: 60 }, 1500n],
    ["a split order", { ...order, chunks: 5, fillDelay: 60 }, 500n],
    ["a limit order", { ...order, toMinAmount: "1" }, 500n],
  ])("covers exactly %s", async (_case, params, amount) => {
    const approvals = createToken({ allowance: 0n });
    expect((await place(params)).isError).toBe(false);
    expect(approvals).toEqual([{ spender, amount }]);
    const [{ order: signed }] = mocks.submitSpotOrder.mock.calls[0];
    expect(BigInt(signed.witness.input.maxAmount)).toBe(amount);
  });

  it("leaves enough for the orders that are still open", async () => {
    const approvals = createToken({ allowance: 400n });
    await place();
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
      expect((await place()).isError).toBe(false);
      expect(approvals).toEqual(amounts.map((amount) => ({ spender, amount })));
    }
  );

  it("stays as it is when the node can't say what the token does", async () => {
    const answerChange = failWith("offline", 4900);
    const approvals = createToken({ allowance: 400n, answerChange });
    expect((await place()).isError).toBe(true);
    expect(approvals).toEqual([]);
    expect(mocks.submitSpotOrder).not.toHaveBeenCalled();
  });

  it.each([
    ["before it is sent", "no gas"],
    ["on chain", `${HASH} failed`],
    ["without an error", `${HASH} left the allowance at 0`],
  ] as const)("says what open orders need when raising it fails %s", async (failure, reason) => {
    createToken({ allowance: 400n, answerChange: refuse, failure });
    expect((await place()).structuredContent).toMatchObject({
      error: { message: expect.stringMatching(`may be 0 now.* still open need 400 .*${reason}`) },
    });
    expect(mocks.submitSpotOrder).not.toHaveBeenCalled();
  });

  it.each([0n, 400n])("has to change on the chain, starting from %d", async (allowance) => {
    createToken({ allowance, failure: "without an error" });
    expect((await place()).structuredContent).toMatchObject({
      error: { message: `Error: Approval transaction ${HASH} left the allowance at ${allowance}` },
    });
    expect(mocks.submitSpotOrder).not.toHaveBeenCalled();
  });

  it("has to be zero after a reset, whatever an open order uses in the same block", async () => {
    const answerChange = () => encodeAnswer(false);
    createToken({ allowance: 400n, answerChange, refusesReset: true, filled: 100n });
    expect((await place()).structuredContent).toMatchObject({
      error: { message: expect.stringContaining(`${HASH} left the allowance at 300`) },
    });
    expect(mocks.submitSpotOrder).not.toHaveBeenCalled();
  });

  it("can be used by an open order in the same block", async () => {
    createToken({ allowance: 400n, filled: 100n });
    expect((await place()).isError).toBe(false);
  });

  it.each([
    ["is sent when the node takes a moment to know the new block", { unknownBlocks: 5 }, 1],
    ["isn't sent when nobody can say whether the approval worked", { unknownBlocks: 99 }, 0],
    ["gives up within a minute when the server is silent", { silence: 10_000 }, 0],
  ])("%s", async (_case, trouble, orders) => {
    const approvals = createToken({ allowance: 0n, ...trouble });
    expect((await place()).isError).toBe(orders === 0);
    expect(approvals).toHaveLength(1);
    expect(mocks.submitSpotOrder).toHaveBeenCalledTimes(orders);
  });

  it("stays as it is when the order can't be signed", async () => {
    const signTypedData = vi.fn().mockRejectedValue(new Error("locked"));
    mocks.getActiveAccount.mockReturnValue({ ...account, signTypedData });
    const approvals = createToken({ allowance: 400n });
    expect((await place()).isError).toBe(true);
    expect(signTypedData).toHaveBeenCalledOnce();
    expect(approvals).toEqual([]);
  });

  it("needs no change when it is unlimited", async () => {
    const approvals = createToken({ allowance: maxUint256 });
    expect((await place()).isError).toBe(false);
    expect(approvals).toEqual([]);
  });

  it("has to be in place before the order is sent", async () => {
    createToken({ allowance: 0n, failure: "on chain" });
    const result = await place();
    expect(result.structuredContent).toMatchObject({
      error: { code: "ORBS_ORDER_ERROR", message: `Error: Approval transaction ${HASH} failed` },
    });
    expect(mocks.submitSpotOrder).not.toHaveBeenCalled();
  });
});
