import { custom } from "viem";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { getX402ToolDefinitions } from "../../src/tools/x402/index.js";
import { confirmationQueue } from "../../src/wallet/confirmation.js";
import { createX402Client } from "../../src/x402/client.js";

// Real x402 client and real signing with a throwaway key. Only the server and the chain are fake.
const wallet = vi.hoisted(() => ({ signTransaction: vi.fn(), signTypedData: vi.fn() }));
vi.mock("../../src/wallet/persistence.js", async () => {
  const { generatePrivateKey, privateKeyToAccount } = await import("viem/accounts");
  const key = privateKeyToAccount(generatePrivateKey());
  wallet.signTypedData.mockImplementation(key.signTypedData);
  const account = { ...key, ...wallet };
  return {
    getActiveAccount: () => account,
    getWalletState: () => ({ mode: "private-key", address: account.address, chainId: 8453 }),
  };
});
// Every read gives zero. A client that can read the chain would find no allowance and sign one.
vi.mock("../../src/config/wallet-factory.js", () => ({
  getTransportForChain: () => custom({ request: async () => `0x${"0".repeat(64)}` }),
}));
vi.mock("../../src/config/env.js", () => ({ getConfig: () => ({}) }));
vi.mock("../../src/policy/config.js", () => ({ resolvePolicy: () => ({ enabled: false }) }));

const PAID_URL = "https://x.test/";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const DAI = "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb";
const approved = { network: "eip155:8453", asset: USDC, amount: "10000" };
const offer = {
  scheme: "exact",
  ...approved,
  payTo: "0x1111111111111111111111111111111111111111",
  maxTimeoutSeconds: 60,
  extra: { name: "USD Coin", version: "2" },
};
const permit2Offer = { ...offer, extra: { ...offer.extra, assetTransferMethod: "permit2" } };

function paymentRequest(...accepts: unknown[]) {
  return { x402Version: 2, resource: { url: PAID_URL, description: "", mimeType: "" }, accepts };
}

function askForPayment(request: object): Response {
  const headers = { "PAYMENT-REQUIRED": btoa(JSON.stringify(request)) };
  return new Response("{}", { status: 402, headers });
}

/** Gives this answer until a payment arrives, and returns the payments. */
function startServer(answer: Response) {
  const payments: Array<{ amount: string; extensions?: object }> = [];
  vi.stubGlobal("fetch", async (input: RequestInfo, init?: RequestInit) => {
    const payment = new Request(input, init).headers.get("PAYMENT-SIGNATURE");
    if (!payment) return answer.clone();
    const { payload, extensions } = JSON.parse(atob(payment));
    const amount = payload.authorization?.value ?? payload.permit2Authorization.permitted.amount;
    payments.push({ amount, ...(extensions && { extensions }) });
    return new Response("content");
  });
  return payments;
}

async function callTool(name: string) {
  const tool = getX402ToolDefinitions().find((definition) => definition.name === name);
  const result = await tool?.handler({ url: PAID_URL });
  return JSON.parse(result?.content[0].text as string);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("x402 payment", () => {
  it.each([
    ["the approved amount", "10000"],
    ["less than approved", "9000"],
  ])("pays when the server asks for %s", async (_case, amount) => {
    const payments = startServer(askForPayment(paymentRequest({ ...offer, amount })));

    const response = await createX402Client(8453, approved).fetchWithPayment(PAID_URL);

    expect(await response.text()).toBe("content");
    expect(payments).toEqual([{ amount }]);
  });

  it.each([
    ["a higher amount", { amount: "10001" }],
    ["another token", { asset: DAI }],
    ["another network", { network: "eip155:1" }],
    ["an empty amount", { amount: "" }],
    ["a decimal amount", { amount: "0.01" }],
    ["an offer it can't sign", { extra: {} }],
  ])("pays nothing when the server switches to %s after approval", async (_case, change) => {
    const payments = startServer(askForPayment(paymentRequest({ ...offer, ...change })));

    const payment = createX402Client(8453, approved).fetchWithPayment(PAID_URL);

    await expect(payment).rejects.toThrow("Nothing was paid");
    expect(payments).toEqual([]);
  });

  it("pays an approved amount above x402's own $1 limit", async () => {
    const amount = "3000000";
    const payments = startServer(askForPayment(paymentRequest({ ...offer, amount })));

    await createX402Client(8453, { ...approved, amount }).fetchWithPayment(PAID_URL);

    expect(payments).toEqual([{ amount }]);
  });

  it("pays at most $1 when no offer was approved", async () => {
    const small = startServer(askForPayment(paymentRequest({ ...offer, amount: "1000000" })));
    await createX402Client(8453).fetchWithPayment(PAID_URL);
    expect(small).toEqual([{ amount: "1000000" }]);

    const large = startServer(askForPayment(paymentRequest({ ...offer, amount: "1000001" })));
    await expect(createX402Client(8453).fetchWithPayment(PAID_URL)).rejects.toThrow(
      "maxAmountPerPayment ($1"
    );
    expect(large).toEqual([]);
  });

  it.each(["erc20ApprovalGasSponsoring", "eip2612GasSponsoring"])(
    "signs nothing but the payment when the server offers %s",
    async (extension) => {
      const extensions = { [extension]: { info: {}, schema: {} } };
      const payments = startServer(askForPayment({ ...paymentRequest(permit2Offer), extensions }));

      await createX402Client(8453, approved).fetchWithPayment(PAID_URL);

      // The payment repeats the server's offer. A signed approval would be added there.
      expect(payments).toEqual([{ amount: "10000", extensions }]);
      expect(wallet.signTypedData.mock.calls.map(([data]) => data.primaryType)).toEqual([
        "PermitWitnessTransferFrom",
      ]);
      expect(wallet.signTransaction).not.toHaveBeenCalled();
    }
  );
});

describe("x402 tools", () => {
  beforeAll(() => {
    confirmationQueue.enabled = false;
  });

  it.each([
    ["EIP-3009", offer],
    ["Permit2", permit2Offer],
  ])("pays an offer with %s", async (_method, payable) => {
    const payments = startServer(askForPayment(paymentRequest(payable)));

    expect(await callTool("x402_fetch")).toEqual({ status: 200, ok: true, body: "content" });
    expect(payments).toMatchObject([{ amount: "10000" }]);
  });

  it("pays an offer whose amount starts with zeros", async () => {
    const padded = { ...offer, amount: "9000".padStart(78, "0") };
    const payments = startServer(askForPayment(paymentRequest(padded, offer)));

    expect(await callTool("x402_fetch")).toMatchObject({ body: "content" });
    expect(payments.map(({ amount }) => Number(amount))).toEqual([9000]);
  });

  it.each([
    ["with another payment scheme", { scheme: "upto" }],
    ["on Solana", { network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp" }],
    ["on an unsupported EVM chain", { network: "eip155:123454321" }],
    ["without a network", { network: undefined }],
    ["without a token", { asset: undefined }],
    ["with a decimal amount", { amount: "0.01" }],
    ["with an amount above 256 bits", { amount: (2n ** 256n).toString() }],
    ["with an amount of 79 digits", { amount: "9000".padStart(79, "0") }],
    ["without a recipient", { payTo: undefined }],
    ["with a recipient that starts with 0X", { payTo: offer.payTo.toUpperCase() }],
    ["without a time limit", { maxTimeoutSeconds: undefined }],
    ["with a time limit in text", { maxTimeoutSeconds: "60" }],
    ["without transfer details", { extra: undefined }],
    ["without the token's version", { extra: { name: "USD Coin" } }],
    ["with an unknown transfer method", { extra: { ...offer.extra, assetTransferMethod: "x" } }],
    ["with an unknown payment flow", { extra: { ...offer.extra, paymentFlow: "x" } }],
  ])("skips an offer %s", async (_case, change) => {
    const unpayable = { ...offer, amount: "9000", ...change };

    const mixed = startServer(askForPayment(paymentRequest(unpayable, offer)));
    expect(await callTool("x402_fetch")).toMatchObject({ body: "content" });
    expect(mixed).toEqual([{ amount: "10000" }]);

    const alone = startServer(askForPayment(paymentRequest(unpayable)));
    expect(await callTool("x402_fetch")).toMatchObject({ error: "X402_NO_PAYABLE_OFFER" });
    expect(alone).toEqual([]);
  });

  it.each([
    ["in x402 version 1", { ...paymentRequest(offer), x402Version: 1 }],
    ["with an empty entry in the list", paymentRequest(null, offer)],
    ["without a list", { x402Version: 2 }],
  ])("asks for no approval of a request %s", async (_case, request) => {
    const payments = startServer(askForPayment(request));

    expect(await callTool("x402_fetch")).toMatchObject({ error: "X402_NO_PAYABLE_OFFER" });
    expect(payments).toEqual([]);
    await expect(createX402Client(8453, approved).fetchWithPayment(PAID_URL)).rejects.toThrow();
  });

  it.each([
    ["nothing readable", "Subscribe first", undefined],
    ["a broken header", "{}", "%%%"],
    ["a version 2 request outside the header", JSON.stringify(paymentRequest(offer)), undefined],
    [
      "more text than x402 reads",
      " ".repeat(2 ** 20 + 1),
      btoa(JSON.stringify(paymentRequest(offer))),
    ],
  ])("reports an error when a 402 has %s", async (_case, body, header) => {
    const headers = header ? { "PAYMENT-REQUIRED": header } : undefined;
    const payments = startServer(new Response(body, { status: 402, headers }));

    const message = expect.stringContaining("not in a form x402 can read");
    expect(await callTool("x402_check_requirements")).toEqual({ error: "X402_ERROR", message });
    expect(await callTool("x402_fetch")).toEqual({ error: "X402_FETCH_ERROR", message });
    expect(payments).toEqual([]);
    await expect(createX402Client(8453, approved).fetchWithPayment(PAID_URL)).rejects.toThrow(
      /Failed to parse payment requirements|body too large/
    );
  });

  it("shows a version 1 request, which only the body carries", async () => {
    const request = { x402Version: 1, accepts: [{ scheme: "exact", network: "base" }] };
    startServer(new Response(JSON.stringify(request), { status: 402 }));

    expect(await callTool("x402_check_requirements")).toEqual({
      paymentRequired: true,
      requirements: request,
    });
    expect(await callTool("x402_fetch")).toMatchObject({ error: "X402_NO_PAYABLE_OFFER" });
  });
});
