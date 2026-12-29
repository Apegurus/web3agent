import {
  type Hex,
  HttpRequestError,
  type HttpTransport,
  TimeoutError,
  createWalletClient,
  custom,
  parseTransaction,
  zeroAddress,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { countSentTransactions, withTransactionCount } from "../../src/wallet/sent-transactions.js";

const MINUTE = 60_000;
const request = vi.fn();
let account = privateKeyToAccount(generatePrivateKey());

function createClient(chainId = 8453, options = {}) {
  const transport = custom({ request }) as unknown as HttpTransport;
  return createWalletClient({
    account,
    chain: { ...base, id: chainId },
    transport: withTransactionCount(transport, chainId, account.address, options),
  });
}

/** A server that keeps a transaction waiting for its answer. */
function delayAnswer() {
  const sent: Hex[] = [];
  let answer: () => void = () => undefined;
  const hash = new Promise<Hex>((resolve) => {
    answer = () => resolve("0x1234");
  });
  request.mockImplementation(({ method, params }) => {
    if (method !== "eth_sendRawTransaction") return "0x1234";
    sent.push(params[0]);
    return hash;
  });
  return { sent, answer };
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
  request.mockReset().mockResolvedValue("0x1234");
});

afterEach(() => {
  vi.useRealTimers();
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
    const { sent, answer } = delayAnswer();
    const sending = send(7);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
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

  it.each([
    ["is silent", new TimeoutError({ body: {}, url: "" }), 8],
    ["breaks the connection", new HttpRequestError({ url: "" }), 8],
    ["has a problem", new HttpRequestError({ status: 502, url: "" }), 8],
    ["is too busy", new HttpRequestError({ status: 429, url: "" }), 0],
  ])("includes one that can be on its way when the server %s", async (_case, error, count) => {
    request.mockImplementation(async ({ method }) => {
      if (method === "eth_sendRawTransaction") throw error;
      return "0x1234";
    });
    await expect(send(7)).rejects.toThrow(error.shortMessage);
    expect(countSentTransactions(8453, account.address)).toBe(count);
    vi.advanceTimersByTime(3 * MINUTE);
    expect(countSentTransactions(8453, account.address)).toBe(0);
  });

  it("leaves out what the server refuses, and everything that isn't sent", async () => {
    await createClient().signMessage({ message: "hello" });
    await createClient().getChainId();
    let sendings = 0;
    request.mockImplementation(async ({ method }) => {
      if (method !== "eth_sendRawTransaction") return "0x1234";
      sendings += 1;
      throw new Error("server error");
    });
    await expect(send(7)).rejects.toThrow("server error");
    expect(countSentTransactions(8453, account.address)).toBe(0);
    // viem repeats other requests, but the first try can have worked although it failed here
    expect(sendings).toBe(1);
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
    const { sent, answer } = delayAnswer();
    // While the server hasn't answered yet, and afterwards
    const sending = send(7, 8453, first);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await expect(send(7, 8453, second)).rejects.toThrow("just sent with the same nonce");
    answer();
    await sending;
    await expect(send(7, 8453, second)).rejects.toThrow("just sent with the same nonce");
    expect(sent).toHaveLength(1);

    await send(8, 8453, second);
    await send(7, 137, second);
    vi.advanceTimersByTime(3 * MINUTE);
    await send(7, 8453, second);
    expect(sent).toHaveLength(4);
  });

  it("can have the number of one that the server refused", async () => {
    request.mockImplementation(async ({ method }) => {
      if (method === "eth_sendRawTransaction") throw new Error("server error");
      return "0x1234";
    });
    await expect(send(7)).rejects.toThrow("server error");
    request.mockResolvedValue("0x1234");
    expect(await send(7, 8453, exclusive)).toBe("0x1234");
  });

  it("doesn't keep other transactions from replacing each other", async () => {
    await send(7);
    expect(await send(7)).toBe("0x1234");
  });
});
