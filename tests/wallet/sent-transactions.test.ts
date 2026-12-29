import { http, type Hex, createWalletClient, parseTransaction, zeroAddress } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { countSentTransactions, withTransactionCount } from "../../src/wallet/sent-transactions.js";

const MINUTE = 60_000;
/** What the server answers to a transaction. viem's real transport reads it. */
const receive = vi.fn<(transaction: Hex) => Promise<Response>>();
let account = privateKeyToAccount(generatePrivateKey());

const accept = async () => Response.json({ jsonrpc: "2.0", id: 1, result: "0x1234" });
/** An error in the answer. Gateways use the same form for their own errors. */
const failWith = (message: string, code = -32_000, status = 200) =>
  Response.json({ jsonrpc: "2.0", id: 1, error: { code, message } }, { status });

function createClient(chainId = 8453, options = {}) {
  return createWalletClient({
    account,
    chain: { ...base, id: chainId },
    transport: withTransactionCount(http("https://node.test"), chainId, account.address, options),
  });
}

/** A server that keeps a transaction waiting for its answer. */
function delayAnswer() {
  let answer: () => void = () => undefined;
  const isReady = new Promise<void>((resolve) => {
    answer = resolve;
  });
  receive.mockImplementation(async () => {
    await isReady;
    return accept();
  });
  return answer;
}

const send = (nonce: number, chainId?: number, options = {}) =>
  createClient(chainId, options).sendTransaction({
    to: zeroAddress,
    nonce,
    gas: 21_000n,
    maxFeePerGas: 1n,
    maxPriorityFeePerGas: 1n,
  });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  account = privateKeyToAccount(generatePrivateKey());
  receive.mockReset().mockImplementation(accept);
  vi.stubGlobal("fetch", async (_url: string, { body, signal }: RequestInit) => {
    const { method, params } = JSON.parse(String(body));
    if (method !== "eth_sendRawTransaction") return accept();
    const isOver = new Promise<never>((_, reject) => {
      signal?.addEventListener("abort", () => reject(new DOMException("too late", "AbortError")));
    });
    return await Promise.race([receive(params[0]), isOver]);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the count of sent transactions", () => {
  it("goes by the number of the last one, for each wallet and chain", async () => {
    expect(countSentTransactions(8453, account.address)).toBe(0);
    expect(await send(7)).toBe("0x1234");
    expect(countSentTransactions(8453, account.address)).toBe(8);
    expect(countSentTransactions(8453, account.address.toLowerCase())).toBe(8);
    expect(countSentTransactions(137, account.address)).toBe(0);
    expect(countSentTransactions(8453, zeroAddress)).toBe(0);

    await send(0, 137);
    expect(countSentTransactions(137, account.address)).toBe(1);
    expect(countSentTransactions(8453, account.address)).toBe(8);
  });

  it("keeps the highest number when two are sent at the same time", async () => {
    await Promise.all([send(8), send(7)]);
    expect(countSentTransactions(8453, account.address)).toBe(9);
  });

  it("ends three minutes after the last one, because the nodes know it by then", async () => {
    await send(7);
    vi.advanceTimersByTime(2 * MINUTE);
    await send(8);
    vi.advanceTimersByTime(3 * MINUTE - 1);
    expect(countSentTransactions(8453, account.address)).toBe(9);
    vi.advanceTimersByTime(1);
    expect(countSentTransactions(8453, account.address)).toBe(0);

    // The number of a transaction that was dropped is used again
    await send(3);
    expect(countSentTransactions(8453, account.address)).toBe(4);
  });

  it("doesn't count a dropped one for longer when an earlier number is sent again", async () => {
    await send(8);
    vi.advanceTimersByTime(3 * MINUTE - 10_000);
    await send(7);
    expect(countSentTransactions(8453, account.address)).toBe(9);
    vi.advanceTimersByTime(10_000);
    expect(countSentTransactions(8453, account.address)).toBe(8);
  });

  it("includes one that the server hasn't answered yet", async () => {
    const answer = delayAnswer();
    const sending = send(7);
    await vi.waitFor(() => expect(receive).toHaveBeenCalledOnce());
    expect(countSentTransactions(8453, account.address)).toBe(8);
    vi.advanceTimersByTime(10 * MINUTE);
    expect(countSentTransactions(8453, account.address)).toBe(8);

    // The three minutes start with the answer
    answer();
    await sending;
    vi.advanceTimersByTime(3 * MINUTE - 1);
    expect(countSentTransactions(8453, account.address)).toBe(8);
    vi.advanceTimersByTime(1);
    expect(countSentTransactions(8453, account.address)).toBe(0);
  });

  it("includes one that the server never answers", async () => {
    vi.useRealTimers();
    vi.useFakeTimers();
    receive.mockReturnValue(new Promise(() => undefined));
    const sending = expect(send(7)).rejects.toThrow("took too long");
    await vi.waitFor(() => expect(receive).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(10_000);
    await sending;
    expect(countSentTransactions(8453, account.address)).toBe(8);
    vi.advanceTimersByTime(3 * MINUTE);
    expect(countSentTransactions(8453, account.address)).toBe(0);
  });

  it.each([
    ["breaks the connection", () => Promise.reject(new TypeError("fetch failed"))],
    ["is a gateway without an answer", () => new Response("Bad Gateway", { status: 502 })],
    ["says so in the form of a node", () => failWith("upstream timeout", -32_603, 504)],
    ["uses the status 408 for that", () => new Response("Request Timeout", { status: 408 })],
    ["has its own code for that", () => failWith("Request timeout on the free tier", 30, 408)],
    ["takes too long to handle it", () => failWith("request timed out", -32_002)],
    ["doesn't hear from the sequencer", () => failWith("context deadline exceeded")],
    ["already has it", () => failWith("already known")],
    ["answers with something else", () => new Response("<html>")],
  ])("includes one that can be on its way when the server %s", async (_case, answer) => {
    receive.mockImplementation(async () => answer());
    await expect(send(7)).rejects.toThrow();
    expect(receive).toHaveBeenCalledOnce();
    expect(countSentTransactions(8453, account.address)).toBe(8);
    vi.advanceTimersByTime(3 * MINUTE);
    expect(countSentTransactions(8453, account.address)).toBe(0);
  });

  it.each([
    ["is too busy", () => new Response("", { status: 429 })],
    ["has a rate limit", () => failWith("over rate limit", -32_016, 429)],
    ["counts requests", () => failWith("Too many request, try again later", 15, 429)],
    ["says when it counts them", () => failWith("50/second request limit reached", -32_007)],
    ["counts compute units", () => failWith("exceeded its compute units per second", 429, 429)],
    ["knows a later one", () => failWith("nonce too low: next nonce 9, tx nonce 7")],
    ["misses the ones before", () => failWith("nonce too high")],
    ["sees too few coins", () => failWith("insufficient funds for gas * price + value")],
    ["says that with status 500", () => failWith("insufficient funds", -32_000, 500)],
    ["says that like Besu", () => failWith("Upfront cost exceeds account balance", -32_004)],
    ["wants a higher fee", () => failWith("transaction underpriced: tip needed 25000000000")],
    ["wants a fee for this block", () => failWith("max fee per gas less than block base fee")],
    ["wants more gas", () => failWith("intrinsic gas too low")],
    ["tried it", () => failWith("execution reverted", 3)],
  ])("leaves out one that the server refuses because it %s", async (_case, answer) => {
    receive.mockImplementation(async () => answer());
    await expect(send(7)).rejects.toThrow();
    expect(receive).toHaveBeenCalledOnce();
    expect(countSentTransactions(8453, account.address)).toBe(0);
  });

  it("leaves out everything that isn't sent", async () => {
    await createClient().signMessage({ message: "hello" });
    await createClient().getChainId();
    expect(countSentTransactions(8453, account.address)).toBe(0);
  });

  it("never makes a transaction look like it failed", async () => {
    const serializedTransaction: Hex = "0x71c0";
    expect(() => parseTransaction(serializedTransaction)).toThrow();
    const hash = await createClient().sendRawTransaction({ serializedTransaction });
    expect(hash).toBe("0x1234");
    expect(countSentTransactions(8453, account.address)).toBe(0);
  });
});

describe("a transaction that has its number for itself", () => {
  const exclusive = { isExclusive: true };

  it.each([
    ["comes after another one", {}, exclusive],
    ["comes before another one", exclusive, {}],
    ["meets one of its own kind", exclusive, exclusive],
  ])("never shares it when it %s", async (_case, first, second) => {
    const answer = delayAnswer();
    // While the server hasn't answered yet, and afterwards
    const sending = send(7, 8453, first);
    await vi.waitFor(() => expect(receive).toHaveBeenCalledOnce());
    await expect(send(7, 8453, second)).rejects.toThrow("just sent with the same nonce");
    answer();
    await sending;
    await expect(send(7, 8453, second)).rejects.toThrow("just sent with the same nonce");
    expect(receive).toHaveBeenCalledOnce();

    await send(8, 8453, second);
    await send(7, 137, second);
    vi.advanceTimersByTime(3 * MINUTE);
    await send(7, 8453, second);
    expect(receive).toHaveBeenCalledTimes(4);
  });

  it("never shares it with one whose answer got lost", async () => {
    receive.mockImplementationOnce(async () => failWith("upstream timeout", -32_603, 504));
    await expect(send(7)).rejects.toThrow("upstream timeout");
    await expect(send(7, 8453, exclusive)).rejects.toThrow("just sent with the same nonce");
    expect(receive).toHaveBeenCalledOnce();
  });

  it("can have the number of one that the server refused", async () => {
    receive.mockImplementationOnce(async () => failWith("insufficient funds"));
    await expect(send(7)).rejects.toThrow("insufficient funds");
    expect(await send(7, 8453, exclusive)).toBe("0x1234");
  });

  it("doesn't keep other transactions from replacing each other", async () => {
    await send(7);
    expect(await send(7)).toBe("0x1234");
  });
});
