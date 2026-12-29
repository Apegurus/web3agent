import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { zeroAddress } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  config: { chainId: 8453, policyEnabled: true },
  getTokenPriceUsd: vi.fn(),
  getWalletState: vi.fn(),
  appendAuditLog: vi.fn(),
}));

vi.mock("../../src/config/env.js", () => ({ getConfig: () => mocks.config }));
vi.mock("../../src/tokens/pricing.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/tokens/pricing.js")>()),
  getTokenPriceUsd: mocks.getTokenPriceUsd,
}));
vi.mock("../../src/evm/services.js", () => ({
  getPublicClientCached: () => ({ getBalance: async () => 10n ** 18n }),
}));
vi.mock("../../src/wallet/persistence.js", () => ({ getWalletState: mocks.getWalletState }));
vi.mock("../../src/wallet/audit.js", () => ({ appendAuditLog: mocks.appendAuditLog }));
vi.mock("../../src/utils/atomic-write.js", () => ({ atomicWriteJson: async () => undefined }));

import { getSpendWindow, resetSpendRecords } from "../../src/policy/spend-tracker.js";
import { NO_SPEND, type Spend, UNKNOWN_SPEND, tokenSpend } from "../../src/policy/spend.js";
import { transactionConfirm } from "../../src/tools/wallet/transaction-confirm.js";
import { formatToolResponse } from "../../src/utils/errors.js";
import { executeWrite } from "../../src/utils/write.js";
import { confirmationQueue, registerExecutor } from "../../src/wallet/confirmation.js";

const WALLET = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const OTHER_WALLET = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
/** 0.02 of Base's own coin */
const COINS = tokenSpend(8453, zeroAddress, "20000000000000000");

const done: CallToolResult = { content: [{ type: "text", text: "{}" }], isError: false };
const executor = vi.fn();

function useWallet(address?: string) {
  mocks.getWalletState.mockReturnValue({
    mode: address ? "private-key" : "read-only",
    address,
    chainId: 8453,
  });
}

async function queue(
  spend: Spend,
  usesWallet = true,
  toolName = "evm_transfer_native"
): Promise<string> {
  const result = await executeWrite({
    toolName,
    description: "Send coins",
    params: { amount: "0.02" },
    executor,
    spend,
    usesWallet,
  });
  return (result.structuredContent as { data: { id: string } }).data.id;
}

async function confirm(id: string): Promise<string> {
  const { structuredContent } = await transactionConfirm({ id });
  const payload = structuredContent as { error?: { code: string } } | undefined;
  return payload?.error?.code ?? "ran";
}

const auditActions = () => mocks.appendAuditLog.mock.calls.map(([entry]) => entry.action);
const queuedIds = () => confirmationQueue.list().map(({ id }) => id);

describe("transaction_confirm", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetSpendRecords();
    confirmationQueue.flushAll();
    confirmationQueue.enabled = true;
    mocks.config.policyEnabled = true;
    executor.mockResolvedValue(done);
    mocks.appendAuditLog.mockResolvedValue(undefined);
    mocks.getTokenPriceUsd.mockResolvedValue(3000);
    useWallet(WALLET);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs the queued write once, and counts what it spends", async () => {
    const result = formatToolResponse({ txHash: "0xabc" });
    executor.mockResolvedValue(result);
    const id = await queue(COINS);
    expect(getSpendWindow().dailyUsd).toBe(0);

    expect(await transactionConfirm({ id })).toBe(result);
    expect(executor.mock.calls).toEqual([[{ amount: "0.02" }]]);
    expect(getSpendWindow()).toMatchObject({ dailyUsd: 60, dailyCount: 1 });
    expect(mocks.appendAuditLog.mock.calls).toMatchObject([
      [{ action: "CONFIRMED", operationId: id, metadata: { txHash: "0xabc" } }],
    ]);

    expect(await confirm(id)).toBe("NOT_FOUND");
    expect(executor).toHaveBeenCalledOnce();
  });

  it("runs once when it is confirmed twice at the same time", async () => {
    const id = await queue(COINS);
    expect((await Promise.all([confirm(id), confirm(id)])).sort()).toEqual(["NOT_FOUND", "ran"]);
    expect(executor).toHaveBeenCalledOnce();
    expect(getSpendWindow().dailyUsd).toBe(60);
  });

  it("checks the limits again, because prices move while a write waits", async () => {
    const id = await queue(COINS);
    mocks.getTokenPriceUsd.mockResolvedValue(6000);
    expect(await confirm(id)).toBe("POLICY_DENIED");
    expect(executor).not.toHaveBeenCalled();

    // It still waits, so it can be confirmed when it fits
    mocks.getTokenPriceUsd.mockResolvedValue(3000);
    expect(await confirm(id)).toBe("ran");
  });

  it("keeps a write waiting while the value that was shown can't be looked up", async () => {
    const coins = { token: zeroAddress, amount: "20000000000000000" };
    const usdc = { token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", amount: "10000" };
    const tokens = (...amounts: { token: string; amount: string }[]): Spend => ({
      kind: "tokens",
      chainId: 8453,
      amounts,
    });
    const allKnown = await queue(tokens(coins, usdc));
    // Nobody can price the second one, not even at the start
    const partlyKnown = await queue(tokens(coins, { token: "not a token", amount: "5" }));

    mocks.getTokenPriceUsd.mockImplementation(async (token) =>
      token === usdc.token ? null : 3000
    );
    expect(await confirm(allKnown)).toBe("VALUE_UNAVAILABLE");
    mocks.getTokenPriceUsd.mockResolvedValue(null);
    expect(await confirm(allKnown)).toBe("VALUE_UNAVAILABLE");
    expect(await confirm(partlyKnown)).toBe("VALUE_UNAVAILABLE");
    expect(executor).not.toHaveBeenCalled();
    expect(queuedIds()).toEqual([allKnown, partlyKnown]);

    mocks.getTokenPriceUsd.mockResolvedValue(3000);
    expect(await confirm(allKnown)).toBe("ran");
    expect(await confirm(partlyKnown)).toBe("ran");
    // $60 and $30, then the known $60
    expect(getSpendWindow().dailyUsd).toBe(150);
  });

  it("doesn't let a new price make up for a lost one", async () => {
    const amounts = [
      { token: zeroAddress, amount: "20000000000000000" },
      { token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", amount: "1000000" },
    ];
    const onlyFirst = async (token: string) => (token === zeroAddress ? 3000 : null);
    const onlySecond = async (token: string) => (token === zeroAddress ? null : 1);
    mocks.getTokenPriceUsd.mockImplementation(onlyFirst);
    const id = await queue({ kind: "tokens", chainId: 8453, amounts });

    mocks.getTokenPriceUsd.mockImplementation(onlySecond);
    expect(await confirm(id)).toBe("VALUE_UNAVAILABLE");
    expect(executor).not.toHaveBeenCalled();
    mocks.getTokenPriceUsd.mockImplementation(onlyFirst);
    expect(await confirm(id)).toBe("ran");
    expect(getSpendWindow().dailyUsd).toBe(60);
  });

  it("needs no price when the limits are off", async () => {
    const id = await queue(COINS);
    mocks.config.policyEnabled = false;
    mocks.getTokenPriceUsd.mockResolvedValue(null);
    expect(await confirm(id)).toBe("ran");
  });

  it("asks an exchange again what an order costs", async () => {
    const order = (amount: number): Spend => ({ kind: "asset", asset: "USDT", amount });
    const readSpend = vi.fn(async () => order(300));
    registerExecutor("exchange_order", executor, readSpend);
    const id = await queue(order(90), false, "exchange_order");
    expect(await confirm(id)).toBe("POLICY_DENIED");
    expect(readSpend.mock.calls).toEqual([[{ amount: "0.02" }]]);

    readSpend.mockResolvedValue(UNKNOWN_SPEND as never);
    expect(await confirm(id)).toBe("VALUE_UNAVAILABLE");
    expect(executor).not.toHaveBeenCalled();

    readSpend.mockResolvedValue(order(95));
    expect(await confirm(id)).toBe("ran");
    expect(getSpendWindow().dailyUsd).toBe(95);
  });

  it("refuses a write when others used up the budget meanwhile", async () => {
    const ids = [];
    for (let i = 0; i < 9; i++) ids.push(await queue(COINS));
    const results = [];
    for (const id of ids) results.push(await confirm(id));
    // $500 an hour fits eight writes of $60
    expect(results).toEqual([...Array(8).fill("ran"), "POLICY_DENIED"]);
    expect(getSpendWindow().hourlyUsd).toBe(480);
  });

  it.each([
    ["an unknown value", UNKNOWN_SPEND],
    ["nothing but network fees", NO_SPEND],
  ])("runs an approved write that spends %s", async (_case, spend) => {
    expect(await confirm(await queue(spend))).toBe("ran");
    expect(getSpendWindow().dailyCount).toBe(0);
  });

  it("doesn't count a write that fails, and doesn't run it again", async () => {
    executor.mockResolvedValueOnce({ content: [{ type: "text", text: "no" }], isError: true });
    const failing = await queue(COINS);
    expect((await transactionConfirm({ id: failing })).isError).toBe(true);

    executor.mockRejectedValueOnce(new Error("boom"));
    const throwing = await queue(COINS);
    expect(await confirm(throwing)).toBe("CONFIRM_FAILED");

    expect(getSpendWindow()).toMatchObject({ dailyUsd: 0, dailyCount: 0 });
    expect(auditActions()).toEqual(["EXECUTION_FAILED", "EXECUTION_FAILED"]);
    expect(queuedIds()).toEqual([]);
  });

  it("runs only with the wallet that queued it", async () => {
    const id = await queue(COINS);
    mocks.getTokenPriceUsd.mockClear();
    useWallet(OTHER_WALLET);
    expect(await confirm(id)).toBe("WALLET_MISMATCH");
    useWallet(undefined);
    expect(await confirm(id)).toBe("WALLET_READ_ONLY");
    // Both are clear before anyone needs a price
    expect(mocks.getTokenPriceUsd).not.toHaveBeenCalled();
    expect(executor).not.toHaveBeenCalled();

    useWallet(WALLET.toUpperCase().replace("0X", "0x"));
    expect(await confirm(id)).toBe("ran");
  });

  it("notices a wallet that changes while the price is looked up", async () => {
    const id = await queue(COINS);
    mocks.getTokenPriceUsd.mockImplementationOnce(async () => {
      useWallet(OTHER_WALLET);
      return 3000;
    });
    expect(await confirm(id)).toBe("WALLET_MISMATCH");
    expect(executor).not.toHaveBeenCalled();
    expect(getSpendWindow().dailyUsd).toBe(0);
    expect(queuedIds()).toEqual([id]);
  });

  it("needs no wallet for a write on an exchange account", async () => {
    useWallet(undefined);
    const id = await queue({ kind: "asset", asset: "USDC", amount: 50 }, false);
    expect(await confirm(id)).toBe("ran");
    expect(getSpendWindow().dailyUsd).toBe(50);
  });

  it("doesn't run a write that waited too long", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const early = await queue(NO_SPEND);
    vi.advanceTimersByTime(confirmationQueue.ttlMs + 1);
    expect(await confirm(early)).toBe("OPERATION_EXPIRED");

    // The time can also run out while the price is looked up
    const late = await queue(COINS);
    mocks.getTokenPriceUsd.mockImplementationOnce(async () => {
      vi.advanceTimersByTime(confirmationQueue.ttlMs + 1);
      return 3000;
    });
    expect(await confirm(late)).toBe("OPERATION_EXPIRED");

    expect(executor).not.toHaveBeenCalled();
    expect(getSpendWindow().dailyUsd).toBe(0);
    expect(auditActions()).toEqual(["EXPIRED", "EXPIRED"]);
  });
});
