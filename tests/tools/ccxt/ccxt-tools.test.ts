import { beforeEach, describe, expect, it, vi } from "vitest";

const mockState = vi.hoisted(() => ({
  listAccountSummaries: vi.fn(),
  describeExchangeCapabilities: vi.fn(),
  invokeCcxtPublicCall: vi.fn(),
  invokeCcxtPrivateRead: vi.fn(),
  invokeCcxtPrivateWrite: vi.fn(),
  getCcxtSpend: vi.fn(),
}));

const mockRegistry = vi.hoisted(() => ({
  accounts: [{ name: "binance_main", exchangeId: "binance", apiKey: "key", secret: "secret" }],
  warnings: [] as string[],
  insecurePermissions: false,
}));

vi.mock("ccxt", () => ({
  default: {
    exchanges: ["binance", "kraken"],
    binance: class {
      id = "binance";
      name = "Binance";
      countries = ["JP"];
      urls = { api: "https://api.binance.com" };
      has = { spot: true, swap: true };
      timeframes = { "1m": "1m" };
    },
    kraken: class {
      id = "kraken";
      name = "Kraken";
      countries = ["US"];
      urls = { api: "https://api.kraken.com" };
      has = { spot: true };
      timeframes = { "1h": "1h" };
    },
  },
}));

vi.mock("../../../src/ccxt/runtime-state.js", () => ({
  getCcxtRuntimeState: () => ({
    factory: {
      getPublicExchange: vi.fn(async () => ({
        id: "binance",
        name: "Binance",
        has: { spot: true },
        loadMarkets: vi.fn(),
      })),
      getPrivateExchange: vi.fn(async () => ({
        id: "binance",
        name: "Binance",
        has: { spot: true, swap: true },
        loadMarkets: vi.fn(),
      })),
    },
    registry: mockRegistry,
  }),
}));

vi.mock("../../../src/config/env.js", () => ({ getConfig: () => ({ chainId: 1 }) }));
vi.mock("../../../src/tokens/pricing.js", () => ({
  getAssetPriceUsd: async () => 1,
  isNativeToken: () => false,
}));
vi.mock("../../../src/wallet/persistence.js", () => ({
  getWalletState: () => ({ mode: "read-only", chainId: 1 }),
}));
vi.mock("../../../src/wallet/audit.js", () => ({ appendAuditLog: async () => undefined }));
vi.mock("../../../src/utils/atomic-write.js", () => ({ atomicWriteJson: async () => undefined }));

vi.mock("../../../src/ccxt/accounts.js", () => ({
  listAccountSummaries: (...args: unknown[]) => mockState.listAccountSummaries(...args),
  accountHasCredentials: (account: { apiKey?: string; secret?: string; privateKey?: string }) =>
    Boolean(account.privateKey) || (Boolean(account.apiKey) && Boolean(account.secret)),
  getAccountByName: vi.fn(),
  resolveExchangeIdFromAccount: vi.fn(),
}));

vi.mock("../../../src/ccxt/capabilities.js", async () => {
  // Re-export the real method-list constants and helper alongside the mocked
  // describeExchangeCapabilities, so listExchanges' supportsPrivate gating
  // logic exercises the production code path.
  const actual = await vi.importActual<typeof import("../../../src/ccxt/capabilities.js")>(
    "../../../src/ccxt/capabilities.js"
  );
  return {
    ...actual,
    describeExchangeCapabilities: (...args: unknown[]) =>
      mockState.describeExchangeCapabilities(...args),
  };
});

vi.mock("../../../src/ccxt/spend.js", () => ({
  getCcxtSpend: (...args: unknown[]) => mockState.getCcxtSpend(...args),
}));

vi.mock("../../../src/ccxt/invoke.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/ccxt/invoke.js")>()),
  invokeCcxtPublicCall: (...args: unknown[]) => mockState.invokeCcxtPublicCall(...args),
  invokeCcxtPrivateRead: (...args: unknown[]) => mockState.invokeCcxtPrivateRead(...args),
  invokeCcxtPrivateWrite: (...args: unknown[]) => mockState.invokeCcxtPrivateWrite(...args),
}));

import type { CcxtPrivateWriteInput } from "../../../src/api/types.js";
import { getSpendWindow, resetSpendRecords } from "../../../src/policy/spend-tracker.js";
import { UNKNOWN_SPEND } from "../../../src/policy/spend.js";
import { getCcxtToolDefinitions, registerCcxtExecutors } from "../../../src/tools/ccxt/index.js";
import { transactionConfirm } from "../../../src/tools/wallet/transaction-confirm.js";
import { confirmationQueue } from "../../../src/wallet/confirmation.js";

function getFirstTextContent(result: {
  content?: Array<{ type: string; text?: string }>;
}): string {
  const part = result.content?.[0];
  expect(part?.type).toBe("text");
  if (!part || part.type !== "text" || typeof part.text !== "string") {
    throw new Error("Expected first content part to be text");
  }
  return part.text;
}

describe("ccxt tool definitions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRegistry.insecurePermissions = false;
    mockState.listAccountSummaries.mockReturnValue([
      {
        name: "binance_main",
        exchangeId: "binance",
        sandbox: false,
      },
    ]);
    mockState.describeExchangeCapabilities.mockReturnValue({
      exchangeId: "binance",
      name: "Binance",
      has: { spot: true },
      marketTypes: ["spot"],
      configuredAccounts: ["binance_main"],
      requiresAuthFor: ["private_read", "private_write"],
      supportedInvocationModes: ["public", "private_read", "private_write"],
    });
    mockState.invokeCcxtPublicCall.mockResolvedValue({
      exchangeId: "binance",
      method: "fetchTicker",
      classification: "public",
      result: { symbol: "BTC/USDT" },
    });
    mockState.invokeCcxtPrivateRead.mockResolvedValue({
      account: "binance_main",
      exchangeId: "binance",
      method: "fetchBalance",
      classification: "private_read",
      result: { total: { USDT: 100 } },
    });
    mockState.invokeCcxtPrivateWrite.mockResolvedValue({
      account: "binance_main",
      exchangeId: "binance",
      method: "createOrder",
      classification: "private_write",
      result: { id: "order-1" },
    });
  });

  it("registers the expected CCXT tool family", () => {
    expect(getCcxtToolDefinitions().map((tool) => tool.name)).toEqual([
      "ccxt_list_exchanges",
      "ccxt_describe_exchange",
      "ccxt_list_accounts",
      "ccxt_public_call",
      "ccxt_private_read",
      "ccxt_private_write",
    ]);
  });

  it("documents configuredOnly as the legacy auth-filter alias", () => {
    const tool = getCcxtToolDefinitions().find((entry) => entry.name === "ccxt_list_exchanges");
    if (!tool) throw new Error("Missing ccxt_list_exchanges tool");

    const properties = tool.inputSchema.properties as Record<string, { description?: string }>;
    expect(properties.configuredOnly.description).toContain("Deprecated alias");
    expect(properties.hasAuth.description).toContain("Preferred");
  });

  it("registers ccxt_private_write with a dynamic riskLevel classifier", () => {
    const tool = getCcxtToolDefinitions().find((t) => t.name === "ccxt_private_write");

    expect(tool).toBeDefined();
    expect(typeof tool?.riskLevel).toBe("function");

    if (typeof tool?.riskLevel !== "function") {
      throw new Error("Expected ccxt_private_write riskLevel to be a classifier function");
    }

    const classify = tool.riskLevel as (args: Record<string, unknown>) => string;
    expect(classify({ method: "createOrder" })).toBe("financial");
    expect(classify({ method: "editOrder" })).toBe("financial");
    expect(classify({ method: "cancelOrder" })).toBe("destructive");
    expect(classify({ method: "setLeverage" })).toBe("destructive");
    expect(classify({})).toBe("financial"); // conservative default when method missing
  });

  it("lists configured accounts through the tool handler", async () => {
    const tool = getCcxtToolDefinitions().find((entry) => entry.name === "ccxt_list_accounts");
    if (!tool) {
      throw new Error("Missing ccxt_list_accounts tool");
    }

    const result = await tool.handler({});

    expect(result.isError).toBe(false);
    expect(getFirstTextContent(result)).toContain("binance_main");
  });

  it("lists exchanges through the tool handler", async () => {
    const tool = getCcxtToolDefinitions().find((entry) => entry.name === "ccxt_list_exchanges");
    if (!tool) throw new Error("Missing ccxt_list_exchanges tool");

    const result = await tool.handler({});

    expect(result.isError).toBe(false);
    const text = getFirstTextContent(result);
    expect(text).toContain("binance");
    expect(text).toContain("kraken");
  });

  it("supportsPrivate requires both credentials and exchange.has private methods (M3 follow-up)", async () => {
    const tool = getCcxtToolDefinitions().find((entry) => entry.name === "ccxt_list_exchanges");
    if (!tool) throw new Error("Missing ccxt_list_exchanges tool");

    // mockRegistry has a credentialed binance account by default.
    // The mocked ccxt module has binance.has = { spot, swap } (no private methods)
    // and kraken.has = { spot } (no credentials configured for kraken).
    const result = await tool.handler({});
    expect(result.isError).toBe(false);

    const exchanges = JSON.parse(getFirstTextContent(result)) as Array<{
      exchangeId: string;
      supportsPrivate: boolean;
    }>;
    const byId = new Map(exchanges.map((e) => [e.exchangeId, e]));

    // binance has credentials but no private methods → supportsPrivate=false
    expect(byId.get("binance")?.supportsPrivate).toBe(false);
    // kraken has neither credentials nor private methods → supportsPrivate=false
    expect(byId.get("kraken")?.supportsPrivate).toBe(false);
  });

  it("supportsPrivate is true when credentials AND private methods are both present", async () => {
    // Re-instantiate ccxt with binance now exposing fetchBalance, then re-import.
    vi.resetModules();
    vi.doMock("ccxt", () => ({
      default: {
        exchanges: ["binance"],
        binance: class {
          id = "binance";
          name = "Binance";
          countries = ["JP"];
          urls = { api: "https://api.binance.com" };
          has = { spot: true, fetchBalance: true };
          timeframes = { "1m": "1m" };
        },
      },
    }));

    const { getCcxtToolDefinitions: getToolsFresh } = await import(
      "../../../src/tools/ccxt/index.js"
    );
    const tool = getToolsFresh().find((entry) => entry.name === "ccxt_list_exchanges");
    if (!tool) throw new Error("Missing ccxt_list_exchanges tool");

    const result = await tool.handler({});
    const exchanges = JSON.parse(getFirstTextContent(result)) as Array<{
      exchangeId: string;
      supportsPrivate: boolean;
    }>;
    const binance = exchanges.find((e) => e.exchangeId === "binance");
    expect(binance?.supportsPrivate).toBe(true);
  });

  it("invokes a public CCXT method through the tool handler", async () => {
    const tool = getCcxtToolDefinitions().find((entry) => entry.name === "ccxt_public_call");
    if (!tool) throw new Error("Missing ccxt_public_call tool");

    const result = await tool.handler({
      exchange: "binance",
      method: "fetchTicker",
      args: ["BTC/USDT"],
    });

    expect(result.isError).toBe(false);
    expect(mockState.invokeCcxtPublicCall).toHaveBeenCalledWith(
      {
        exchange: "binance",
        method: "fetchTicker",
        args: ["BTC/USDT"],
      },
      expect.anything()
    );
  });
});

describe("ccxt_private_write", () => {
  const usdt = (amount: number) => ({ kind: "asset", asset: "USDT", amount });
  const order: CcxtPrivateWriteInput = {
    account: "binance_main",
    method: "createOrder",
    args: ["BTC/USDT", "limit", "sell", 0.001, 50000],
    params: { reduceOnly: true },
  };

  async function write(input: object) {
    const tool = getCcxtToolDefinitions().find(({ name }) => name === "ccxt_private_write");
    if (!tool) throw new Error("Missing ccxt_private_write tool");
    const { structuredContent } = (await tool.handler({ ...input })) as {
      structuredContent?: { data?: Record<string, unknown>; error?: Record<string, unknown> };
    };
    return structuredContent;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    resetSpendRecords();
    confirmationQueue.flushAll();
    confirmationQueue.enabled = true;
    mockRegistry.insecurePermissions = false;
    mockState.getCcxtSpend.mockResolvedValue(usdt(50));
    mockState.invokeCcxtPrivateWrite.mockResolvedValue({ result: { id: "order-1" } });
  });

  it("asks with every detail of the order, then runs it with every setting", async () => {
    const queued = await write(order);
    expect(queued?.data).toMatchObject({ status: "pending_confirmation", estimatedUsd: 50 });
    expect(queued?.data?.summary).toContain(
      'CCXT createOrder on account binance_main with ["BTC/USDT","limit","sell",0.001,50000,{"reduceOnly":true}] (50 USDT, about $50.00)'
    );
    expect(mockState.invokeCcxtPrivateWrite).not.toHaveBeenCalled();

    const result = await transactionConfirm({ id: queued?.data?.id });
    expect(getFirstTextContent(result)).toContain("order-1");
    expect(mockState.invokeCcxtPrivateWrite.mock.calls).toEqual([[order, expect.anything()]]);
    expect(getSpendWindow().dailyUsd).toBe(50);
  });

  it("prices an order again when it is confirmed", async () => {
    registerCcxtExecutors();
    const id = (await write(order))?.data?.id;
    mockState.getCcxtSpend.mockClear().mockResolvedValue(usdt(500));
    expect((await transactionConfirm({ id })).structuredContent).toMatchObject({
      error: { code: "POLICY_DENIED" },
    });
    expect(mockState.getCcxtSpend.mock.calls).toEqual([[order, expect.anything()]]);
    expect(mockState.invokeCcxtPrivateWrite).not.toHaveBeenCalled();
  });

  it("runs an order at once when approvals are off", async () => {
    confirmationQueue.enabled = false;
    expect((await write(order))?.data).toEqual({ result: { id: "order-1" } });
    expect(mockState.invokeCcxtPrivateWrite.mock.calls).toEqual([[order, expect.anything()]]);
    expect(getSpendWindow().dailyUsd).toBe(50);
  });

  it.each([true, false])("keeps an order over the limit away (approvals: %s)", async (enabled) => {
    confirmationQueue.enabled = enabled;
    mockState.getCcxtSpend.mockResolvedValue(usdt(500));
    expect((await write(order))?.error).toMatchObject({ code: "POLICY_DENIED" });
    expect(confirmationQueue.list()).toEqual([]);
    expect(mockState.invokeCcxtPrivateWrite).not.toHaveBeenCalled();
  });

  it("asks for an order of unknown value, and refuses it when approvals are off", async () => {
    mockState.getCcxtSpend.mockResolvedValue(UNKNOWN_SPEND);
    const queued = await write(order);
    expect(queued?.data).toMatchObject({ status: "pending_confirmation", estimatedUsd: null });
    expect(queued?.data?.summary).toContain("(value unknown)");

    confirmationQueue.enabled = false;
    expect((await write(order))?.error).toMatchObject({ code: "POLICY_DENIED" });
    expect(mockState.invokeCcxtPrivateWrite).not.toHaveBeenCalled();
  });

  it("asks for a market buy with its estimate, and refuses it when approvals are off", async () => {
    mockState.getCcxtSpend.mockResolvedValue({ ...usdt(50), uncapped: true });
    const queued = await write(order);
    expect(queued?.data?.summary).toContain(
      "(50 USDT at the current price, about $50.00, but it can take more)"
    );
    await transactionConfirm({ id: queued?.data?.id });
    expect(mockState.invokeCcxtPrivateWrite).toHaveBeenCalledOnce();
    expect(getSpendWindow().dailyUsd).toBe(50);

    confirmationQueue.enabled = false;
    expect((await write(order))?.error).toMatchObject({ code: "POLICY_DENIED" });
    expect(mockState.invokeCcxtPrivateWrite).toHaveBeenCalledOnce();
  });

  it.each([
    { method: "withdraw", args: ["USDT", 1, "0xabc"] },
    { method: "sapiPrivatePostAssetTransfer", args: [{ asset: "USDT", amount: "100" }] },
  ])("refuses $method without approvals or with a readable config file", async (input) => {
    confirmationQueue.enabled = false;
    expect((await write({ account: "binance_main", ...input }))?.error?.message).toContain(
      `Method '${input.method}' requires confirmation to be enabled`
    );

    confirmationQueue.enabled = true;
    mockRegistry.insecurePermissions = true;
    expect((await write({ account: "binance_main", ...input }))?.error?.message).toContain(
      "insecure permissions"
    );
    expect(confirmationQueue.list()).toEqual([]);
    expect(mockState.invokeCcxtPrivateWrite).not.toHaveBeenCalled();
  });

  it("refuses methods that aren't private writes", async () => {
    expect((await write({ account: "binance_main", method: "fetchBalance" }))?.error).toMatchObject(
      {
        message: "Method fetchBalance is not allowed for ccxt_private_write",
      }
    );
    expect(mockState.getCcxtSpend).not.toHaveBeenCalled();
    expect(confirmationQueue.list()).toEqual([]);
  });
});
