import {
  type Hex,
  type HttpTransport,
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

function createClient(chainId = 8453) {
  const transport = custom({ request }) as unknown as HttpTransport;
  return createWalletClient({
    account,
    chain: { ...base, id: chainId },
    transport: withTransactionCount(transport, chainId, account.address),
  });
}

const send = (nonce: number, chainId?: number) =>
  createClient(chainId).sendTransaction({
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
