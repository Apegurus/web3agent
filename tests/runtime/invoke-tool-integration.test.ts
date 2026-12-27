import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { RuntimeConfig } from "../../src/types/config.js";

vi.mock("../../src/ccxt/runtime-state.js", () => {
  const cancelOrder = vi.fn(async () => {
    throw new Error("MOCK_EXCHANGE_NO_NETWORK: cancelOrder");
  });
  const createOrder = vi.fn(async () => {
    throw new Error("MOCK_EXCHANGE_NO_NETWORK: createOrder");
  });
  const loadMarkets = vi.fn(async () => ({}));

  const mockExchange = {
    id: "mock",
    name: "mock",
    has: {
      spot: true,
      fetchBalance: true,
      fetchOpenOrders: true,
      createOrder: true,
      cancelOrder: true,
    },
    symbols: ["BTC/USDT"],
    markets: { "BTC/USDT": { symbol: "BTC/USDT" } },
    cancelOrder,
    createOrder,
    loadMarkets,
  };

  const factory = {
    getPublicExchange: vi.fn(async () => mockExchange),
    getPrivateExchange: vi.fn(async () => mockExchange),
    getConfiguredAccounts: vi.fn(() => [
      { name: "test-account", exchangeId: "mock", apiKey: "x", secret: "y" },
    ]),
  };

  const registry = {
    accounts: [{ name: "test-account", exchangeId: "mock", apiKey: "x", secret: "y" }],
    warnings: [],
    insecurePermissions: false,
    configPath: undefined,
  };

  return {
    getCcxtRuntimeState: () => ({ factory, registry }),
  };
});

vi.mock("../../src/ccxt/accounts.js", () => ({
  accountHasCredentials: () => true,
  resolveExchangeIdFromAccount: () => "mock",
  listAccountSummaries: () => [{ name: "test-account", exchangeId: "mock", sandbox: false }],
  getAccountByName: () => ({
    name: "test-account",
    exchangeId: "mock",
    apiKey: "x",
    secret: "y",
  }),
}));

function buildTestConfig(overrides: Partial<RuntimeConfig> = {}): RuntimeConfig {
  return {
    chainId: 1,
    privateKey: undefined,
    mnemonic: undefined,
    walletAccountIndex: 0,
    walletAddressIndex: 0,
    rpcUrl: undefined,
    chainRpcUrls: {},
    confirmWrites: false,
    confirmTtlMinutes: 30,
    etherscanApiKey: undefined,
    lifiApiKey: undefined,
    zeroxApiKey: undefined,
    coingeckoApiKey: undefined,
    orbsPartner: undefined,
    ...overrides,
  };
}

function parseToolText(result: {
  content: Array<{ type: string; text?: string }>;
}): Record<string, unknown> {
  const firstContent = result.content[0];
  expect(firstContent?.type).toBe("text");
  if (!firstContent || typeof firstContent.text !== "string") {
    throw new Error("Expected first tool response content item to be text");
  }
  return JSON.parse(firstContent.text) as Record<string, unknown>;
}

const SLOW_INTEGRATION_TIMEOUT_MS = 15_000;

describe("managed-runtime invokeTool — integration with the spending limits", () => {
  let homeDir = "";
  let originalHome: string | undefined;

  beforeAll(() => {
    homeDir = mkdtempSync(join(tmpdir(), "web3agent-it-home-"));
    originalHome = process.env.HOME;
    process.env.HOME = homeDir;
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  afterAll(async () => {
    const { confirmationQueue } = await import("../../src/wallet/confirmation.js");
    await confirmationQueue.flushPendingPersists();
    process.env.HOME = originalHome;
    rmSync(homeDir, { recursive: true, force: true });
  });

  it(
    "lets an exchange write that spends nothing reach the exchange",
    async () => {
      const { createRuntime } = await import("../../src/runtime/managed-runtime.js");
      const runtime = await createRuntime({
        config: buildTestConfig({ confirmWrites: false }),
      });

      try {
        const result = await runtime.invokeTool("ccxt_private_write", {
          account: "test-account",
          method: "cancelOrder",
          args: ["fake-id", "BTC/USDT"],
        });

        expect(result.structuredContent).toMatchObject({
          error: {
            code: "CCXT_PRIVATE_WRITE_ERROR",
            message: expect.stringContaining("MOCK_EXCHANGE_NO_NETWORK: cancelOrder"),
          },
        });
      } finally {
        await runtime.shutdown();
      }
    },
    SLOW_INTEGRATION_TIMEOUT_MS
  );

  it(
    "keeps an order of unknown value away from the exchange when approvals are off",
    async () => {
      const { createRuntime } = await import("../../src/runtime/managed-runtime.js");
      const runtime = await createRuntime({
        config: buildTestConfig({ confirmWrites: false }),
      });

      try {
        const result = await runtime.invokeTool("ccxt_private_write", {
          account: "test-account",
          method: "createOrder",
          args: ["BTC/USDT", "market", "buy", 0.001],
        });

        expect(result.structuredContent).toMatchObject({
          error: { code: "POLICY_DENIED", details: { reasonCode: "VALUE_UNKNOWN" } },
        });
      } finally {
        await runtime.shutdown();
      }
    },
    SLOW_INTEGRATION_TIMEOUT_MS
  );

  it(
    "doesn't send a write that is still being checked when approvals are turned off",
    async () => {
      const { createRuntime } = await import("../../src/runtime/managed-runtime.js");
      const { confirmationQueue } = await import("../../src/wallet/confirmation.js");
      const runtime = await createRuntime({
        config: buildTestConfig({ confirmWrites: true }),
      });

      try {
        const cancelling = runtime.invokeTool("ccxt_private_write", {
          account: "test-account",
          method: "cancelOrder",
          args: ["fake-id", "BTC/USDT"],
        });
        confirmationQueue.enabled = false;
        expect((await cancelling).structuredContent).toMatchObject({
          error: { code: "APPROVALS_CHANGED" },
        });
      } finally {
        await runtime.shutdown();
      }
    },
    SLOW_INTEGRATION_TIMEOUT_MS
  );

  it("T1-integration: wallet_activate → transaction_confirm succeeds from read-only state (CONFIRM_WRITES=true)", async () => {
    vi.stubEnv("WEB3AGENT_ALLOW_AGENT_VISIBLE_SECRETS", "1");

    try {
      const { createRuntime } = await import("../../src/runtime/managed-runtime.js");
      const runtime = await createRuntime({
        config: buildTestConfig({ confirmWrites: true }),
      });

      try {
        const enqueue = await runtime.invokeTool("wallet_activate", {
          privateKey: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        });
        expect(enqueue.isError).toBe(false);
        const enqueuePayload = parseToolText(enqueue);
        expect(enqueuePayload.status).toBe("pending_confirmation");
        const pendingId = enqueuePayload.id;
        expect(typeof pendingId).toBe("string");

        const confirm = await runtime.invokeTool("transaction_confirm", {
          id: pendingId,
        });
        expect(confirm.isError).toBe(false);
        const confirmPayload = parseToolText(confirm);
        expect(typeof confirmPayload.address).toBe("string");
        expect(confirmPayload.mode).toBe("private-key");
      } finally {
        await runtime.shutdown();
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("createRuntime({ env: { OWS_PASSPHRASE } }) selects ows without reading process.env", async () => {
    Reflect.deleteProperty(process.env, "OWS_PASSPHRASE");
    const { resetWalletBackend, setOwsPackageResolverForTests } = await import(
      "../../src/wallet/backend-selector.js"
    );
    setOwsPackageResolverForTests(() => "/fake/ows/path");
    resetWalletBackend();
    const { createRuntime } = await import("../../src/runtime/managed-runtime.js");
    const runtime = await createRuntime({
      env: { CHAIN_ID: "8453", OWS_PASSPHRASE: "from-options" },
    });
    try {
      const result = await runtime.invokeTool("wallet_info", {});
      const payload = JSON.parse(result.content[0].text);
      expect(payload.backend).toBe("ows");
      expect(payload.passphraseConfigured).toBe(true);
    } finally {
      await runtime.shutdown();
    }
  });

  it("two createRuntime calls with different OWS env each get the right backend", async () => {
    Reflect.deleteProperty(process.env, "OWS_PASSPHRASE");
    const { resetWalletBackend, setOwsPackageResolverForTests } = await import(
      "../../src/wallet/backend-selector.js"
    );
    setOwsPackageResolverForTests(() => "/fake/ows/path");
    resetWalletBackend();
    const { createRuntime } = await import("../../src/runtime/managed-runtime.js");
    const r1 = await createRuntime({
      env: { CHAIN_ID: "8453", OWS_PASSPHRASE: "agent-1" },
    });
    const r2 = await createRuntime({
      env: { CHAIN_ID: "8453", OWS_PASSPHRASE: "agent-2" },
    });
    try {
      const info1 = JSON.parse((await r1.invokeTool("wallet_info", {})).content[0].text);
      const info2 = JSON.parse((await r2.invokeTool("wallet_info", {})).content[0].text);
      expect(info1.backend).toBe("ows");
      expect(info2.backend).toBe("ows");
    } finally {
      await r1.shutdown();
      await r2.shutdown();
    }
  });
});
