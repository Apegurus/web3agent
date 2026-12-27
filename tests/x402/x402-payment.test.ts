import { http } from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createX402Client } from "../../src/x402/client.js";

// Real x402 client and real signing with a throwaway key. Only the server is fake.
vi.mock("../../src/wallet/persistence.js", async () => {
  const { generatePrivateKey, privateKeyToAccount } = await import("viem/accounts");
  const account = privateKeyToAccount(generatePrivateKey());
  return { getActiveAccount: () => account };
});
vi.mock("../../src/config/wallet-factory.js", () => ({ getTransportForChain: () => http() }));

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const DAI = "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb";
const approved = { network: "eip155:8453", asset: USDC, amount: "10000" };

/** Asks for a payment until one arrives, and returns the amounts that were signed. */
function startServer(offer: { network?: string; asset?: string; amount?: string } = {}): string[] {
  const signedAmounts: string[] = [];
  vi.stubGlobal("fetch", async (request: Request) => {
    const payment = request.headers.get("PAYMENT-SIGNATURE");
    if (payment) {
      signedAmounts.push(JSON.parse(atob(payment)).payload.authorization.value);
      return new Response("content");
    }
    const requirements = {
      x402Version: 2,
      resource: { url: request.url, description: "", mimeType: "text/plain" },
      accepts: [
        {
          scheme: "exact",
          ...approved,
          payTo: "0x1111111111111111111111111111111111111111",
          maxTimeoutSeconds: 60,
          extra: { name: "USD Coin", version: "2" },
          ...offer,
        },
      ],
    };
    return new Response(JSON.stringify(requirements), {
      status: 402,
      headers: { "PAYMENT-REQUIRED": btoa(JSON.stringify(requirements)) },
    });
  });
  return signedAmounts;
}

describe("x402 payment", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ["the approved amount", "10000"],
    ["less than approved", "9000"],
  ])("pays when the server asks for %s", async (_case, amount) => {
    const signedAmounts = startServer({ amount });

    const response = await createX402Client(8453, approved).fetchWithPayment("https://x.test/");

    expect(await response.text()).toBe("content");
    expect(signedAmounts).toEqual([amount]);
  });

  it.each([
    ["a higher amount", { amount: "10001" }],
    ["another token", { asset: DAI }],
    ["another network", { network: "eip155:1" }],
    ["an empty amount", { amount: "" }],
    ["a decimal amount", { amount: "0.01" }],
  ])("pays nothing when the server switches to %s after approval", async (_case, offer) => {
    const signedAmounts = startServer(offer);

    const payment = createX402Client(8453, approved).fetchWithPayment("https://x.test/");

    await expect(payment).rejects.toThrow("Nothing was paid");
    expect(signedAmounts).toEqual([]);
  });

  it("pays an approved amount above x402's own $1 limit", async () => {
    const signedAmounts = startServer({ amount: "3000000" });

    await createX402Client(8453, { ...approved, amount: "3000000" }).fetchWithPayment(
      "https://x.test/"
    );

    expect(signedAmounts).toEqual(["3000000"]);
  });

  it("pays at most $1 when no offer was approved", async () => {
    const small = startServer({ amount: "1000000" });
    await createX402Client(8453).fetchWithPayment("https://x.test/");
    expect(small).toEqual(["1000000"]);

    const large = startServer({ amount: "1000001" });
    await expect(createX402Client(8453).fetchWithPayment("https://x.test/")).rejects.toThrow(
      "maxAmountPerPayment ($1"
    );
    expect(large).toEqual([]);
  });
});
