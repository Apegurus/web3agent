import {
  type Hex,
  decodeFunctionData,
  encodeFunctionResult,
  erc20Abi,
  isAddressEqual,
  keccak256,
  maxUint256,
  parseTransaction,
  toHex,
  zeroAddress,
  zeroHash,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ submitSpotOrder: vi.fn(), getActiveAccount: vi.fn() }));

vi.mock("../../../src/config/env.js", () => {
  const chainRpcUrls = { 137: "https://137.test", 8453: "https://8453.test" };
  const getConfig = () => ({ chainId: 8453, chainRpcUrls });
  return { getConfig, tryGetConfig: getConfig };
});
vi.mock("../../../src/wallet/persistence.js", () => ({
  getActiveAccount: mocks.getActiveAccount,
  getWalletState: () => ({ mode: "private-key", address: mocks.getActiveAccount().address }),
}));
vi.mock("../../../src/orbs/spot-client.js", () => ({ submitSpotOrder: mocks.submitSpotOrder }));

import { PERMIT2_ADDRESS, prepareSwap } from "../../../src/orbs/liquidity-hub.js";
import { getSpotContracts } from "../../../src/orbs/spot-config.js";
import {
  evmWaitForTransaction,
  executeApproveTokenSpendingNow,
} from "../../../src/tools/evm/handlers.js";
import { executeSpotOrderNow } from "../../../src/tools/orbs/orders.js";
import { limitSigningTime, withSigningTime } from "../../../src/wallet/signing-time.js";

const TOKEN = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const WETH = "0x4200000000000000000000000000000000000006";
const SECOND = 1_000;
const MINUTE = 60 * SECOND;

interface Answer {
  result?: unknown;
  error?: { code: number; message: string };
}

interface Question {
  method: string;
  /** Whether it is about a block that the node doesn't know yet. */
  isTooNew: boolean;
  /** Whether it is about the transactions that wait for a block. */
  isPending: boolean;
  at: number;
}

interface Rules {
  allowance: bigint;
  /** What the token answers when an allowance goes from one amount to another. Usually "true". */
  answerChange?: Answer;
  /** Fails every approval of an amount. */
  failure?: "before it is sent" | "on chain" | "without an error";
  /** Doesn't even let an allowance go to zero, and doesn't say so. */
  refusesReset?: boolean;
  /** What an open order takes in the block of an approval. */
  filled?: bigint;
  /** How much later the nodes know about blocks and transactions. Only receipts are there at once. */
  lag?: number;
  /** Lets a transaction take the place of one with the same number that waits for a block. */
  replaces?: boolean;
  /** What the server does instead of answering, if anything. */
  interfere?: (question: Question) => Promise<Answer | Response | undefined> | undefined;
}

const encodeAnswer = (result: boolean): Answer => ({
  result: encodeFunctionResult({ abi: erc20Abi, functionName: "approve", result }),
});
const failWith = (message: string, code = -32_000): Answer => ({ error: { code, message } });
/** USDT on Ethereum refuses to change an allowance that isn't zero. */
const refusal = failWith("execution reverted", 3);
const sayNo = encodeAnswer(false);

const servers = new Map<string, (method: string, params: string[]) => Promise<Answer | Response>>();

/** A chain with one token and a new block every second. viem's real clients talk to it. */
function createChain(rules: Rules, chainId = 8453) {
  const { lag = 0 } = rules;
  const approvals: { spender: Hex; amount: bigint }[] = [];
  const questions: Question[] = [];
  /** The wallet's transactions, with what is allowed after each. */
  const sent: { sentAt: number; minedAt: number; allowance: bigint; hash?: Hex }[] = [];
  const getBlock = (nonce: number) => Math.ceil(sent[nonce].minedAt / SECOND);
  const describeTransaction = (nonce: number, hash = sent[nonce].hash) => ({
    hash,
    from: mocks.getActiveAccount().address,
    nonce: toHex(nonce),
  });
  const nonces = new Map<string, number>();

  const getAllowance = () => sent.at(-1)?.allowance ?? rules.allowance;
  /** A transaction of another app. It waits for its block this long. */
  const addTransaction = (allowance: bigint, waits = SECOND) => {
    sent.push({ sentAt: Date.now(), minedAt: Date.now() + waits, allowance });
  };
  const answerApproval = (allowance: bigint, amount: bigint) =>
    (allowance > 0n && amount > 0n && rules.answerChange) || encodeAnswer(true);

  function send(transaction: Hex): Answer {
    const { to, data = "0x", nonce = 0 } = parseTransaction(transaction);
    if (rules.replaces && sent.length === nonce + 1 && sent[nonce].minedAt > Date.now()) sent.pop();
    if (nonce !== sent.length) return failWith(`nonce too ${nonce < sent.length ? "low" : "high"}`);
    expect(isAddressEqual(to ?? zeroAddress, TOKEN)).toBe(true);
    const { args } = decodeFunctionData({ abi: erc20Abi, data });
    const [spender, amount] = args as [Hex, bigint];
    approvals.push({ spender, amount });

    let allowance = getAllowance();
    const isRefused = [refusal, sayNo].includes(answerApproval(allowance, amount));
    const isChanged = amount === 0n ? !rules.refusesReset : !isRefused && !rules.failure;
    if (isChanged) allowance = amount;
    if (allowance > 0n) allowance -= rules.filled ?? 0n;
    const hash = keccak256(transaction);
    nonces.set(hash, nonce);
    sent.push({ sentAt: Date.now(), minedAt: Date.now() + SECOND, allowance, hash });
    return { result: hash };
  }

  servers.set(`${chainId}.test`, async (method, params) => {
    const newestBlock = Math.floor((Date.now() - lag) / SECOND);
    let block = newestBlock;
    const isPending = method === "eth_getTransactionCount" && params[1] === "pending";
    if (method === "eth_call" || (method === "eth_getTransactionCount" && !isPending)) {
      // Without a number, the node that answers can be the last one to know anything
      block = Number(params[1]) || 0;
    }
    const question = { method, isTooNew: block > newestBlock, isPending, at: Date.now() };
    questions.push(question);
    const interference = await rules.interfere?.(question);
    if (interference) return interference;
    if (question.isTooNew) return failWith("header not found");

    const mined = sent.filter(({ minedAt }) => minedAt <= block * SECOND);
    const allowance = mined.at(-1)?.allowance ?? rules.allowance;
    switch (method) {
      case "eth_blockNumber":
        return { result: toHex(newestBlock) };
      case "eth_getBlockByNumber": {
        const number = params[0] === "latest" ? newestBlock : Number(params[0]);
        const transactions = [...sent.keys()]
          .filter((nonce) => getBlock(nonce) === number)
          .map((nonce) => describeTransaction(nonce));
        return { result: { number: toHex(number), baseFeePerGas: "0x1", transactions } };
      }
      case "eth_maxPriorityFeePerGas":
        return { result: "0x1" };
      case "eth_estimateGas":
        return rules.failure === "before it is sent" && allowance === 0n
          ? failWith("no gas")
          : { result: "0xffff" };
      case "eth_getTransactionCount": {
        const known = sent.filter(({ sentAt }) => sentAt <= Date.now() - lag);
        return { result: toHex(params[1] === "pending" ? known.length : mined.length) };
      }
      case "eth_getTransactionByHash": {
        const nonce = nonces.get(params[0]);
        return {
          result: nonce === undefined ? null : describeTransaction(nonce, params[0] as Hex),
        };
      }
      case "eth_getTransactionReceipt": {
        const nonce = sent.findIndex(({ hash }) => hash === params[0]);
        if (nonce === -1 || sent[nonce].minedAt > Date.now()) return { result: null };
        const status = rules.failure === "on chain" ? "0x0" : "0x1";
        const blockNumber = toHex(getBlock(nonce));
        return { result: { status, blockNumber, transactionHash: params[0], logs: [] } };
      }
      case "eth_call": {
        const { data } = params[0] as unknown as { data: Hex };
        const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data });
        if (functionName === "approve") return answerApproval(allowance, args[1]);
        return { result: toHex(allowance, { size: 32 }) };
      }
      case "eth_sendRawTransaction":
        return send(params[0] as Hex);
      default:
        return failWith("method not found", -32_601);
    }
  });
  return { approvals, questions, sent, addTransaction, getAllowance };
}

/** Lets time pass at once. */
async function withoutWaiting<T>(run: () => Promise<T>, time = MINUTE): Promise<T> {
  const [result] = await Promise.allSettled([run(), vi.advanceTimersByTimeAsync(time)]);
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  servers.clear();
  vi.stubGlobal("fetch", async (url: string, { body, signal }: RequestInit) => {
    const { id, method, params } = JSON.parse(String(body));
    const isOver = new Promise<never>((_, reject) => {
      signal?.addEventListener("abort", () => reject(new DOMException("too late", "AbortError")));
    });
    const server = servers.get(new URL(url).host);
    if (!server) throw new Error(`Nobody answers at ${url}`);
    const answer = await Promise.race([server(method, params), isOver]);
    return answer instanceof Response ? answer : Response.json({ jsonrpc: "2.0", id, ...answer });
  });
  // What a wallet sent is remembered for a while, so each test takes a new one
  mocks.getActiveAccount.mockReturnValue(privateKeyToAccount(generatePrivateKey()));
  mocks.submitSpotOrder.mockResolvedValue({ ok: true, status: 200, response: { hash: "0x1" } });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const swap = (inAmount = "500", chainId = 8453) =>
  prepareSwap({ chainId, fromToken: TOKEN, inAmount, account: mocks.getActiveAccount() });
const revoke = () => {
  const params = { tokenAddress: TOKEN, spenderAddress: PERMIT2_ADDRESS, amount: "0" };
  return executeApproveTokenSpendingNow({ ...params, chainId: 8453 });
};

describe("the allowance for an Orbs swap", () => {
  it.each([
    { allowance: 0n, amount: 500n },
    { allowance: 400n, amount: 900n },
  ])("adds exactly this swap to $allowance", async ({ allowance, amount }) => {
    const { approvals } = createChain({ allowance });
    await withoutWaiting(swap);
    expect(approvals).toEqual([{ spender: PERMIT2_ADDRESS, amount }]);
  });

  it.each([maxUint256, maxUint256 - 500n, 2n ** 96n - 1n])(
    "stays as it is when it has no limit (%d)",
    async (allowance) => {
      const { approvals, addTransaction } = createChain({ allowance });
      // It needs no approval, so it doesn't matter what other apps do
      addTransaction(allowance, 10 * MINUTE);
      await withoutWaiting(swap);
      expect(approvals).toEqual([]);
    }
  );

  it("stays as it is when there is nothing to swap", async () => {
    const { approvals } = createChain({ allowance: 400n });
    await withoutWaiting(() => swap("0"));
    expect(approvals).toEqual([]);
  });

  it.each([
    ["any token", undefined, [500n, 1000n]],
    ["a token that only changes it from zero", refusal, [500n, 0n, 1000n]],
  ])("covers two swaps of %s at the same time", async (_case, answerChange, amounts) => {
    const { approvals } = createChain({ allowance: 0n, answerChange });
    await withoutWaiting(() => Promise.all([swap(), swap()]));
    expect(approvals.map(({ amount }) => amount)).toEqual(amounts);
  });

  it("can still be changed after an approval that failed", async () => {
    const rules: Rules = { allowance: 0n, failure: "on chain" };
    const { approvals } = createChain(rules);
    await expect(withoutWaiting(swap)).rejects.toThrow("failed");
    rules.failure = undefined;
    await withoutWaiting(swap);
    expect(approvals).toHaveLength(2);
  });

  it("doesn't hold up another chain when a server is silent", async () => {
    createChain({ allowance: 0n, interfere: () => new Promise<never>(() => undefined) });
    const { approvals } = createChain({ allowance: 0n }, 137);
    const silent = swap().catch((e: unknown) => String(e));
    await withoutWaiting(() => swap("500", 137), 5 * SECOND);
    expect(approvals).toHaveLength(1);
    expect(await withoutWaiting(() => silent)).toContain("took too long");
  });
});

describe("an allowance that something else changes", () => {
  const answerOldBlock: Rules["interfere"] = ({ method, at }) =>
    method === "eth_blockNumber"
      ? Promise.resolve({ result: toHex(Math.floor(at / SECOND) - 5) })
      : undefined;

  it.each([
    ["is confirmed, but the nodes lag behind", { lag: 5 * SECOND }, true],
    ["is confirmed, but one node lags behind", { interfere: answerOldBlock }, true],
    ["is still waiting for a block", {}, false],
  ])("stays revoked when the revocation %s", async (_case, rules, waits) => {
    const { approvals } = createChain({ allowance: 400n, ...rules });
    await withoutWaiting(async () => {
      const { structuredContent } = await revoke();
      const { txHash } = (structuredContent as { data: { txHash: Hex } }).data;
      if (waits) await evmWaitForTransaction({ chainId: 8453, txHash });
      await swap();
    });
    expect(approvals.map(({ amount }) => amount)).toEqual([0n, 500n]);
  });

  it("waits for another app", async () => {
    const { approvals, addTransaction } = createChain({ allowance: 400n });
    addTransaction(0n, 10 * SECOND);
    await withoutWaiting(swap);
    expect(approvals.map(({ amount }) => amount)).toEqual([500n]);
  });

  it("waits for three and a half minutes, but no longer", async () => {
    const { approvals, questions, addTransaction } = createChain({ allowance: 400n });
    addTransaction(0n, 3.5 * MINUTE - 2 * SECOND);
    await withoutWaiting(swap, 4 * MINUTE);
    expect(approvals.map(({ amount }) => amount)).toEqual([500n]);

    const end = Date.now() + 3.5 * MINUTE;
    addTransaction(0n, 3.5 * MINUTE);
    await expect(withoutWaiting(swap, 4 * MINUTE)).rejects.toThrow("waiting for a block");
    expect(approvals).toHaveLength(1);
    expect(questions.at(-1)?.at).toBeLessThan(end);
  });

  it.each<[string, (question: Question) => boolean]>([
    ["the block", ({ method }) => method === "eth_blockNumber"],
    ["the allowance", ({ method }) => method === "eth_call"],
    ["what still waits for a block", ({ isPending }) => isPending],
  ])("stays as it is when the server says %s only after that time", async (_case, isMeant) => {
    const start = Date.now();
    const { approvals, questions, addTransaction } = createChain({
      allowance: 400n,
      interfere: async (question) => {
        const isSlow = question.at - start > 3.4 * MINUTE && isMeant(question);
        if (isSlow) await new Promise((resolve) => setTimeout(resolve, 8 * SECOND));
        return undefined;
      },
    });
    addTransaction(0n, 3.4 * MINUTE);
    await expect(withoutWaiting(swap, 4 * MINUTE)).rejects.toThrow("waiting for a block");
    expect(approvals).toEqual([]);
    expect(questions.at(-1)?.at).toBeLessThan(start + 3.5 * MINUTE);
  });

  it("stays as it is when the server breaks down before that time is over", async () => {
    const start = Date.now();
    const { approvals, questions, addTransaction } = createChain({
      allowance: 400n,
      interfere: async ({ at }) =>
        at - start > 3.4 * MINUTE ? failWith("no database", -32_603) : undefined,
    });
    addTransaction(0n, 3.4 * MINUTE);
    await expect(withoutWaiting(swap, 4 * MINUTE)).rejects.toThrow("no database");
    expect(approvals).toEqual([]);
    expect(questions.at(-1)?.at).toBeLessThan(start + 3.5 * MINUTE);
  });

  it.each([
    ["has been accepted", 0],
    ["is still on its way to the server", 5 * SECOND],
  ])("stays revoked when a revocation with the same number %s", async (_case, delay) => {
    let revocation: ReturnType<typeof revoke> | undefined;
    let isSent = false;
    const { approvals, getAllowance } = createChain({
      allowance: 400n,
      replaces: true,
      interfere: async ({ method }) => {
        // The first request of the approval itself
        if (method === "eth_fillTransaction" && !revocation) {
          revocation = revoke();
          await (delay ? vi.waitUntil(() => isSent) : revocation);
        }
        if (method === "eth_sendRawTransaction") {
          isSent = true;
          if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
        }
        return undefined;
      },
    });
    await expect(withoutWaiting(swap)).rejects.toThrow("just sent with the same nonce");
    expect((await revocation)?.isError).toBe(false);
    expect(approvals.map(({ amount }) => amount)).toEqual([0n]);
    expect(getAllowance()).toBe(0n);
  });

  it("doesn't let a revocation get lost that has the number of an approval", async () => {
    // The node doesn't know the approval yet, so it gives its number away again
    const { approvals, getAllowance } = createChain({
      allowance: 400n,
      replaces: true,
      lag: 5 * SECOND,
    });
    const swapping = swap();
    await vi.waitFor(() => expect(approvals).toHaveLength(1));
    expect((await revoke()).structuredContent).toMatchObject({
      error: { message: expect.stringContaining("just sent with the same nonce") },
    });
    await withoutWaiting(() => swapping);
    expect((await revoke()).isError).toBe(false);
    expect(approvals.map(({ amount }) => amount)).toEqual([900n, 0n]);
    expect(getAllowance()).toBe(0n);
  });

  it("isn't overwritten by an approval that comes a moment later", async () => {
    const chain = createChain({
      allowance: 400n,
      interfere: ({ method }) => {
        // The first request of the approval itself
        if (method === "eth_fillTransaction") chain.addTransaction(0n);
        return undefined;
      },
    });
    await expect(withoutWaiting(swap)).rejects.toThrow("nonce too low");
    expect(chain.getAllowance()).toBe(0n);
  });

  it.each([
    ["comes after the reset", "eth_getTransactionReceipt", 1],
    ["takes the place of the reset", "eth_getTransactionByHash", 0],
  ])("stays revoked when the revocation %s", async (_case, moment, nonce) => {
    const chain = createChain({
      allowance: 400n,
      answerChange: refusal,
      interfere: ({ method }) => {
        const minedAt = Date.now() + SECOND;
        if (method === moment && !chain.sent.some(({ hash }) => hash === zeroHash)) {
          chain.sent[nonce] = { sentAt: Date.now(), minedAt, allowance: 0n, hash: zeroHash };
        }
        return undefined;
      },
    });
    await expect(withoutWaiting(swap)).rejects.toThrow(/may be 0 now.*(came in between|failed)$/s);
    expect(chain.approvals.map(({ amount }) => amount)).toEqual([0n]);
    expect(chain.sent.map(({ hash }) => hash)).toContain(zeroHash);
  });

  it("doesn't wait forever for a transaction that was dropped", async () => {
    const { approvals, sent } = createChain({ allowance: 400n });
    await withoutWaiting(revoke, 0);
    sent.pop();
    const swapping = swap();
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    expect(approvals.map(({ amount }) => amount)).toEqual([0n]);
    await withoutWaiting(() => swapping, 2 * MINUTE);
    expect(approvals.map(({ amount }) => amount)).toEqual([0n, 900n]);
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
    const { approvals } = createChain({ allowance: 0n });
    expect((await place(params)).isError).toBe(false);
    expect(approvals).toEqual([{ spender, amount }]);
    const [{ order: signed }] = mocks.submitSpotOrder.mock.calls[0];
    expect(BigInt(signed.witness.input.maxAmount)).toBe(amount);
  });

  it("leaves enough for the orders that are still open", async () => {
    const { approvals } = createChain({ allowance: 400n });
    await place();
    expect(approvals).toEqual([{ spender, amount: 900n }]);
  });

  it.each([
    ["refuses a change", refusal, [0n, 900n]],
    ["answers a change with no", sayNo, [0n, 900n]],
    ["answers a change with nothing", { result: "0x" }, [900n]],
  ])(
    "starts from zero only if it has to, when a token %s",
    async (_case, answerChange, amounts) => {
      const { approvals } = createChain({ allowance: 400n, answerChange });
      expect((await place()).isError).toBe(false);
      expect(approvals).toEqual(amounts.map((amount) => ({ spender, amount })));
    }
  );

  it("stays as it is when the node can't say what the token does", async () => {
    const { approvals } = createChain({ allowance: 400n, answerChange: failWith("offline") });
    expect((await place()).isError).toBe(true);
    expect(approvals).toEqual([]);
    expect(mocks.submitSpotOrder).not.toHaveBeenCalled();
  });

  it.each([
    ["before it is sent", "no gas"],
    ["on chain", "failed"],
    ["without an error", "left the allowance at 0"],
  ] as const)("says what open orders need when raising it fails %s", async (failure, reason) => {
    createChain({ allowance: 400n, answerChange: refusal, failure });
    expect((await place()).structuredContent).toMatchObject({
      error: {
        message: expect.stringMatching(
          new RegExp(`may be 0 now.* still open need 400 .*${reason}`, "s")
        ),
      },
    });
    expect(mocks.submitSpotOrder).not.toHaveBeenCalled();
  });

  it.each([0n, 400n])("has to change on the chain, starting from %d", async (allowance) => {
    createChain({ allowance, failure: "without an error" });
    expect((await place()).structuredContent).toMatchObject({
      error: { message: expect.stringMatching(`^Error: .* left the allowance at ${allowance}$`) },
    });
    expect(mocks.submitSpotOrder).not.toHaveBeenCalled();
  });

  it("has to be zero after a reset, whatever an open order uses in the same block", async () => {
    createChain({ allowance: 400n, answerChange: sayNo, refusesReset: true, filled: 100n });
    expect((await place()).structuredContent).toMatchObject({
      error: { message: expect.stringContaining("left the allowance at 300") },
    });
    expect(mocks.submitSpotOrder).not.toHaveBeenCalled();
  });

  it("can be used by an open order in the same block", async () => {
    createChain({ allowance: 400n, filled: 100n });
    expect((await place()).isError).toBe(false);
  });

  it("is checked when the nodes take a moment to know the new block", async () => {
    const { approvals, questions } = createChain({ allowance: 0n, lag: 5 * SECOND });
    expect((await place()).isError).toBe(false);
    expect(approvals).toHaveLength(1);
    expect(questions.some(({ isTooNew }) => isTooNew)).toBe(true);
  });

  it.each([
    ["doesn't know it", async () => undefined],
    [
      "fails slowly",
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 2.1 * SECOND));
        return undefined;
      },
    ],
    [
      "wants to be asked again in an hour",
      async () => new Response("", { status: 429, headers: { "Retry-After": "3600" } }),
    ],
    ["is silent", () => new Promise<never>(() => undefined)],
  ])(
    "isn't asked about for more than 15 seconds when the server %s",
    async (_case, answerTooNew) => {
      const { questions } = createChain({
        allowance: 0n,
        lag: 60 * MINUTE,
        interfere: ({ isTooNew }) => (isTooNew ? answerTooNew() : undefined),
      });
      expect((await place()).isError).toBe(true);
      expect(mocks.submitSpotOrder).not.toHaveBeenCalled();

      const times = questions.filter(({ isTooNew }) => isTooNew).map(({ at }) => at);
      expect(times.length).toBeGreaterThan(1);
      expect(Math.max(...times) - times[0]).toBeLessThan(15 * SECOND);
    }
  );

  it("stays as it is when the order can't be signed", async () => {
    const signTypedData = vi.fn().mockRejectedValue(new Error("locked"));
    mocks.getActiveAccount.mockReturnValue({ ...mocks.getActiveAccount(), signTypedData });
    const { approvals } = createChain({ allowance: 400n });
    expect((await place()).isError).toBe(true);
    expect(signTypedData).toHaveBeenCalledOnce();
    expect(approvals).toEqual([]);
  });

  it.each([
    ["earlier transactions take too long", refusal, 60, 90 * SECOND, []],
    ["its approval takes too long", undefined, 1, 0, [900n]],
    // Open orders get their part back
    ["a reset takes too long", refusal, 1, 0, [0n, 400n]],
  ])(
    "isn't enough when the order runs out because %s",
    async (_case, answerChange, expiry, waits, amounts) => {
      const { approvals, addTransaction } = createChain({ allowance: 400n, answerChange });
      if (waits) addTransaction(400n, waits);
      const params = { ...order, toMinAmount: "1", expiry };
      const placed = await withoutWaiting(() => executeSpotOrderNow(params), 2 * MINUTE);
      expect(placed.structuredContent).toMatchObject({
        error: { message: expect.stringContaining("The order ran out") },
      });
      expect(approvals.map(({ amount }) => amount)).toEqual(amounts);
      expect(mocks.submitSpotOrder).not.toHaveBeenCalled();
    }
  );

  it("comes back after a reset, although the time to sign is over", async () => {
    mocks.getActiveAccount.mockReturnValue(limitSigningTime(mocks.getActiveAccount()));
    const { approvals } = createChain({ allowance: 400n, answerChange: refusal });
    const placeLate = async () => {
      await new Promise((resolve) => setTimeout(resolve, 10 * MINUTE - SECOND));
      return await executeSpotOrderNow(order);
    };
    await withoutWaiting(() => withSigningTime(placeLate), 11 * MINUTE);
    expect(approvals.map(({ amount }) => amount)).toEqual([0n, 900n]);
  });

  it("needs no change when it is unlimited", async () => {
    const { approvals } = createChain({ allowance: maxUint256 });
    expect((await place()).isError).toBe(false);
    expect(approvals).toEqual([]);
  });

  it("has to be in place before the order is sent", async () => {
    createChain({ allowance: 0n, failure: "on chain" });
    expect((await place()).structuredContent).toMatchObject({
      error: { code: "ORBS_ORDER_ERROR", message: expect.stringMatching(/^Error: .* failed$/) },
    });
    expect(mocks.submitSpotOrder).not.toHaveBeenCalled();
  });
});
