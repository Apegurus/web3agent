import { type LocalAccount, zeroAddress } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getAccount: vi.fn() }));

vi.mock("../../src/config/env.js", () => {
  const getConfig = () => ({ chainId: 8453, chainRpcUrls: { 8453: "https://8453.test" } });
  return { getConfig, tryGetConfig: getConfig };
});
vi.mock("../../src/wallet/backend-selector.js", () => ({
  getWalletBackend: () => ({ getAccount: mocks.getAccount }),
}));

import { createWalletClientForChain } from "../../src/config/wallet-factory.js";
import { getActiveAccount } from "../../src/wallet/persistence.js";
import { withSigningTime } from "../../src/wallet/signing-time.js";

const MINUTE = 60_000;
const account = privateKeyToAccount(generatePrivateKey());
const wait = (minutes: number) => new Promise((resolve) => setTimeout(resolve, minutes * MINUTE));

const transaction = { chainId: 8453, to: zeroAddress, gas: 21_000n, maxFeePerGas: 1n, nonce: 7 };
const typedData = {
  domain: { chainId: 8453 },
  types: { Hello: [{ name: "to", type: "address" }] },
  primaryType: "Hello",
  message: { to: zeroAddress },
} as const;
const authorization = { chainId: 8453, address: zeroAddress, nonce: 7 };
const signatures: [string, (signer: LocalAccount) => Promise<unknown> | undefined][] = [
  ["a transaction", (signer) => signer.signTransaction(transaction)],
  ["typed data", (signer) => signer.signTypedData(typedData)],
  ["a message", (signer) => signer.signMessage({ message: "hello" })],
  ["a hash", (signer) => signer.sign?.({ hash: `0x${"1".repeat(64)}` })],
  ["an authorization", (signer) => signer.signAuthorization?.(authorization)],
];

beforeEach(() => {
  vi.useFakeTimers();
  mocks.getAccount.mockReturnValue(account);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the signatures of a write", () => {
  it.each(signatures)("cover %s for ten minutes", async (_name, sign) => {
    const signer = getActiveAccount() as LocalAccount;
    const late = (minutes: number) =>
      withSigningTime(async () => {
        await wait(minutes);
        return await sign(signer);
      });
    const inTime = late(9.99);
    const tooLate = expect(late(10)).rejects.toThrow("more than 10 minutes ago");
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(await inTime).toEqual(await sign(account));
    expect(await inTime).toBeTruthy();
    await tooLate;
  });

  it("have no limit outside a write", async () => {
    const signer = getActiveAccount() as LocalAccount;
    await withSigningTime(async () => signer.address);
    vi.advanceTimersByTime(60 * MINUTE);
    expect(await signer.signMessage({ message: "hello" })).toMatch(/^0x/);
  });

  it("are missing for a transfer that a busy server held up for an hour", async () => {
    const methods: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, { body }: RequestInit) => {
      const { id, method } = JSON.parse(String(body));
      methods.push(method);
      if (methods.length === 1) {
        return new Response("", { status: 429, headers: { "Retry-After": "3600" } });
      }
      const block = { number: "0x1", baseFeePerGas: "0x1", transactions: [] };
      const result = method === "eth_getBlockByNumber" ? block : "0x1";
      return Response.json({ jsonrpc: "2.0", id, result });
    });
    const client = createWalletClientForChain(getActiveAccount(), 8453);
    const transfer = { account: client.account, chain: client.chain, to: zeroAddress, value: 1n };
    const sending = expect(
      withSigningTime(() => client.sendTransaction(transfer as never))
    ).rejects.toThrow("more than 10 minutes ago");
    await vi.advanceTimersByTimeAsync(2 * 60 * MINUTE);
    await sending;
    expect(methods.length).toBeGreaterThan(1);
    expect(methods).not.toContain("eth_sendRawTransaction");
  });
});
