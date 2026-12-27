import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolDefinition } from "../../src/tools/register.js";
import { getX402ToolDefinitions, registerX402Executors } from "../../src/tools/x402/index.js";
import { confirmationQueue, registerExecutor } from "../../src/wallet/confirmation.js";

vi.mock("@x402/fetch", () => ({
  x402Client: vi.fn().mockImplementation(() => ({
    register: vi.fn().mockReturnThis(),
  })),
  wrapFetchWithPayment: vi
    .fn()
    .mockReturnValue(
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: "test" }), { status: 200 }))
    ),
}));

vi.mock("@x402/evm", () => ({
  ExactEvmScheme: vi.fn().mockImplementation(() => ({})),
  toClientEvmSigner: vi.fn().mockReturnValue({}),
}));

vi.mock("@x402/core/http", () => ({
  decodePaymentRequiredHeader: vi.fn(),
}));

vi.mock("../../src/x402/client.js", () => ({
  probePaymentRequirements: vi.fn().mockResolvedValue({
    requirements: null,
    probeResponse: new Response("response body", { status: 200 }),
  }),
  createX402Client: vi.fn().mockReturnValue({
    client: {},
    fetchWithPayment: vi.fn().mockResolvedValue(new Response("response body", { status: 200 })),
  }),
}));

vi.mock("../../src/config/env.js", () => ({ getConfig: () => ({}) }));

vi.mock("../../src/policy/config.js", async () => {
  const { DEFAULT_TREASURY_POLICY } = await import("../../src/policy/types.js");
  return { resolvePolicy: () => DEFAULT_TREASURY_POLICY };
});

vi.mock("../../src/wallet/persistence.js", () => ({
  getWalletState: vi.fn().mockReturnValue({
    mode: "private-key",
    address: "0x1234567890123456789012345678901234567890",
    chainId: 8453,
  }),
  getActiveAccount: vi.fn().mockReturnValue({
    address: "0x1234567890123456789012345678901234567890",
  }),
}));

vi.mock("../../src/wallet/confirmation.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/wallet/confirmation.js")>();
  return {
    ...real,
    confirmationQueue: new real.ConfirmationQueueManager(true),
    registerExecutor: vi.fn(),
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("response body", { status: 200 }));
});

const approvedUsdc = {
  network: "eip155:8453",
  asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  amount: "10000",
};
const usdcOnBase = {
  scheme: "exact",
  ...approvedUsdc,
  payTo: "0xabc",
  maxTimeoutSeconds: 60,
  extra: { name: "USDC", decimals: 6 },
};

function mockPaymentRequired(accepts: unknown[] = [usdcOnBase]) {
  return {
    x402Version: 2,
    resource: { url: "https://example.com/api", method: "GET" },
    accepts,
  };
}

function fetchTool(): ToolDefinition {
  return getX402ToolDefinitions().find((t) => t.name === "x402_fetch") as ToolDefinition;
}

/** Calls x402_fetch for a URL whose server asks for one of these payments. */
async function fetchWithOffers(accepts: unknown[]) {
  const { probePaymentRequirements } = await import("../../src/x402/client.js");
  vi.mocked(probePaymentRequirements).mockResolvedValueOnce({
    requirements: mockPaymentRequired(accepts),
    probeResponse: new Response("", { status: 402 }),
    // biome-ignore lint/suspicious/noExplicitAny: servers can send malformed offers
  } as any);
  return fetchTool().handler({ url: "https://example.com/api" });
}

async function queuePayment(accepts: unknown[]) {
  const result = await fetchWithOffers(accepts);
  const { id } = JSON.parse(result.content[0].text as string);
  return confirmationQueue.list().find((operation) => operation.id === id);
}

describe("x402_check_requirements", () => {
  it("returns no payment required when URL is not 402", async () => {
    const tools = getX402ToolDefinitions();
    const tool = tools.find((t) => t.name === "x402_check_requirements") as ToolDefinition;
    const result = await tool.handler({ url: "https://example.com/api" });
    expect(result.isError).toBe(false);
    const parsed = JSON.parse(result.content[0].text as string);
    expect(parsed.paymentRequired).toBe(false);
  });

  it("returns payment requirements when URL returns 402", async () => {
    const { probePaymentRequirements } = await import("../../src/x402/client.js");
    vi.mocked(probePaymentRequirements).mockResolvedValueOnce({
      requirements: mockPaymentRequired(),
      probeResponse: new Response("", { status: 402 }),
      // biome-ignore lint/suspicious/noExplicitAny: mock object for testing — PaymentRequired has many required fields
    } as any);
    const tools = getX402ToolDefinitions();
    const tool = tools.find((t) => t.name === "x402_check_requirements") as ToolDefinition;
    const result = await tool.handler({ url: "https://example.com/api" });
    expect(result.isError).toBe(false);
    const parsed = JSON.parse(result.content[0].text as string);
    expect(parsed.paymentRequired).toBe(true);
    expect(parsed.requirements.accepts[0].amount).toBe("10000");
  });

  it("has readOnlyHint annotation", () => {
    const tools = getX402ToolDefinitions();
    const tool = tools.find((t) => t.name === "x402_check_requirements") as ToolDefinition;
    expect(tool.annotations?.readOnlyHint).toBe(true);
  });
});

describe("x402_fetch — confirmation gating", () => {
  it("executes directly when no payment required (no confirmation needed)", async () => {
    const tools = getX402ToolDefinitions();
    const tool = tools.find((t) => t.name === "x402_fetch") as ToolDefinition;
    const result = await tool.handler({ url: "https://example.com/api" });
    expect(result.isError).toBe(false);
    const parsed = JSON.parse(result.content[0].text as string);
    expect(parsed.status).toBe(200);
    expect(parsed.ok).toBe(true);
  });

  it("queues confirmation when payment is required", async () => {
    const { probePaymentRequirements } = await import("../../src/x402/client.js");
    vi.mocked(probePaymentRequirements).mockResolvedValueOnce({
      requirements: mockPaymentRequired(),
      probeResponse: new Response("", { status: 402 }),
      // biome-ignore lint/suspicious/noExplicitAny: mock object for testing
    } as any);
    const tools = getX402ToolDefinitions();
    const tool = tools.find((t) => t.name === "x402_fetch") as ToolDefinition;
    const result = await tool.handler({ url: "https://example.com/api" });
    expect(result.isError).toBe(false);
    const parsed = JSON.parse(result.content[0].text as string);
    expect(parsed.status).toBe("pending_confirmation");
    expect(parsed.id).toBeTruthy();
  });

  it("rejects in read-only mode", async () => {
    const { probePaymentRequirements } = await import("../../src/x402/client.js");
    vi.mocked(probePaymentRequirements).mockResolvedValueOnce({
      requirements: mockPaymentRequired(),
      probeResponse: new Response("", { status: 402 }),
      // biome-ignore lint/suspicious/noExplicitAny: mock object for testing
    } as any);
    const { getWalletState } = await import("../../src/wallet/persistence.js");
    vi.mocked(getWalletState).mockReturnValueOnce({
      mode: "read-only",
      chainId: 8453,
      accountIndex: 0,
      addressIndex: 0,
    });
    const tools = getX402ToolDefinitions();
    const tool = tools.find((t) => t.name === "x402_fetch") as ToolDefinition;
    const result = await tool.handler({ url: "https://example.com/api" });
    expect(result.isError).toBe(true);
    const err = JSON.parse(result.content[0].text as string);
    expect(err.error).toBe("WALLET_READ_ONLY");
  });

  it("has destructiveHint annotation", () => {
    const tools = getX402ToolDefinitions();
    const tool = tools.find((t) => t.name === "x402_fetch") as ToolDefinition;
    expect(tool.annotations?.destructiveHint).toBe(true);
  });

  it("pays on the offer's network, not on the wallet's", async () => {
    const { createX402Client } = await import("../../src/x402/client.js");
    const usdcOnPolygon = {
      network: "eip155:137",
      asset: "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174",
      amount: "10000",
    };
    const originalEnabled = confirmationQueue.enabled;
    confirmationQueue.enabled = false;

    await fetchWithOffers([{ ...usdcOnBase, ...usdcOnPolygon }]);

    confirmationQueue.enabled = originalEnabled;
    expect(vi.mocked(createX402Client)).toHaveBeenCalledWith(137, usdcOnPolygon);
  });

  it("names the token, amount and network in the approval", async () => {
    const queued = await queuePayment([usdcOnBase]);

    expect(queued?.description).toBe(
      `Pay 0.01 USDC (10000 units of ${usdcOnBase.asset}) on Base (eip155:8453) to access https://example.com/api`
    );
    expect(queued?.params.approvedPayment).toEqual(approvedUsdc);
  });

  it("shows the contract and the raw amount of a token it doesn't know", async () => {
    const asset = "0x1111111111111111111111111111111111111111";

    const queued = await queuePayment([{ ...usdcOnBase, asset }]);

    expect(queued?.description).toContain(
      `Pay 10000 units of token ${asset} on Base (eip155:8453)`
    );
  });

  it.each([
    ["on Solana", { network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp" }],
    ["on an unsupported EVM chain", { network: "eip155:123454321" }],
    ["without a network", { network: undefined }],
    ["without a token", { asset: undefined }],
    ["with a decimal amount", { amount: "0.01" }],
    ["with another payment scheme", { scheme: "upto" }],
  ])("skips an offer %s", async (_case, change) => {
    const unpayable = { ...usdcOnBase, ...change };

    const queued = await queuePayment([null, unpayable, usdcOnBase]);
    expect(queued?.params.approvedPayment).toEqual(approvedUsdc);

    const result = await fetchWithOffers([unpayable]);
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text as string).error).toBe("X402_NO_PAYABLE_OFFER");
  });

  it("queues nothing when the price can't be checked", async () => {
    const { probePaymentRequirements } = await import("../../src/x402/client.js");
    vi.mocked(probePaymentRequirements).mockRejectedValueOnce(new Error("fetch failed"));
    const queuedBefore = confirmationQueue.list().length;

    const result = await fetchTool().handler({ url: "https://example.com/api" });

    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text as string)).toEqual({
      error: "X402_FETCH_ERROR",
      message: "fetch failed",
    });
    expect(confirmationQueue.list()).toHaveLength(queuedBefore);
  });

  it("refuses a payment above the x402 limit", async () => {
    const result = await fetchWithOffers([{ ...usdcOnBase, amount: "10000000000" }]);

    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text as string).error).toBe("POLICY_DENIED");
  });

  it("pays nothing for an approval that doesn't record the offer", async () => {
    const { createX402Client } = await import("../../src/x402/client.js");
    registerX402Executors();
    const execute = vi.mocked(registerExecutor).mock.calls[0][1];

    const result = await execute({ url: "https://example.com/api", paymentChainId: 8453 });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("nothing was paid");
    expect(createX402Client).not.toHaveBeenCalled();
  });
});
