import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getBalance: vi.fn(),
  getPublicClientCached: vi.fn(),
  getWalletState: vi.fn(),
}));

vi.mock("../../src/config/env.js", () => ({ getConfig: () => ({}) }));
vi.mock("../../src/policy/config.js", async () => {
  const { DEFAULT_TREASURY_POLICY } = await import("../../src/policy/types.js");
  return { resolvePolicy: () => DEFAULT_TREASURY_POLICY };
});
vi.mock("../../src/evm/services.js", () => ({
  getPublicClientCached: mocks.getPublicClientCached,
}));
vi.mock("../../src/tokens/pricing.js", () => ({ getTokenPriceUsd: async () => 3000 }));
vi.mock("../../src/wallet/persistence.js", () => ({ getWalletState: mocks.getWalletState }));

import { type LimitedWrite, checkLimits, runWithinLimits } from "../../src/policy/gate.js";
import {
  getRecentRecords,
  getSpendWindow,
  resetSpendRecords,
} from "../../src/policy/spend-tracker.js";

const WALLET = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const done: CallToolResult = { content: [{ type: "text", text: "{}" }], isError: false };

function spending(usd: number | null, write: Partial<LimitedWrite> = {}): LimitedWrite {
  return {
    toolName: "evm_transfer_erc20",
    quote: { usd, knownUsd: usd ?? 0, text: "" },
    walletAddress: WALLET,
    approval: false,
    ...write,
  };
}

function spendingCoins(usd: number) {
  return spending(usd, {
    quote: { usd, knownUsd: usd, native: { chainId: 8453, usd }, text: "" },
  });
}

beforeEach(() => {
  resetSpendRecords();
  vi.clearAllMocks();
  mocks.getPublicClientCached.mockReturnValue({ getBalance: mocks.getBalance });
  mocks.getBalance.mockResolvedValue(10n ** 18n);
  mocks.getWalletState.mockReturnValue({ address: WALLET });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("runWithinLimits", () => {
  it("counts what a write spends when it succeeds", async () => {
    expect(await runWithinLimits(spending(40), async () => done)).toBe(done);
    expect(getRecentRecords()).toMatchObject([
      { toolName: "evm_transfer_erc20", estimatedUsd: 40, walletAddress: WALLET },
    ]);
  });

  it("doesn't count a write that fails", async () => {
    const failed = { ...done, isError: true };
    expect(await runWithinLimits(spending(40), async () => failed)).toBe(failed);
    await expect(
      runWithinLimits(spending(40), async () => {
        throw new Error("no gas");
      })
    ).rejects.toThrow("no gas");
    expect(getSpendWindow()).toMatchObject({ dailyUsd: 0, dailyCount: 0 });
  });

  it("explains a refusal and doesn't run the write", async () => {
    const run = vi.fn();
    const result = await runWithinLimits(spending(150), run);
    expect(run).not.toHaveBeenCalled();
    expect(result.structuredContent).toMatchObject({
      ok: false,
      error: {
        code: "POLICY_DENIED",
        details: {
          reasonCode: "SINGLE_TX_LIMIT",
          currentSpend: { hourlyUsd: 0 },
          limits: { maxSingleTransactionUsd: 100, maxHourlyUsd: 500, maxDailyUsd: 2000 },
        },
      },
    });
  });

  it("doesn't let writes at the same time share one budget", async () => {
    const run = vi.fn(async () => done);
    const results = await Promise.all(
      Array.from({ length: 6 }, () => runWithinLimits(spending(90), run))
    );
    expect(results.filter((result) => result.isError)).toHaveLength(1);
    expect(run).toHaveBeenCalledTimes(5);
    expect(getSpendWindow().hourlyUsd).toBe(450);
  });

  it("counts the known part of an approved write of unknown value", async () => {
    const quote = { usd: null, knownUsd: 30, text: "" };
    await runWithinLimits(spending(null, { approval: true, quote }), async () => done);
    expect(getSpendWindow()).toMatchObject({ dailyUsd: 30, dailyCount: 1 });
  });

  it("doesn't run with another wallet than the one it checked", async () => {
    const run = vi.fn();
    mocks.getBalance.mockImplementationOnce(async () => {
      mocks.getWalletState.mockReturnValue({ address: `0x${"b".repeat(40)}` });
      return 10n ** 18n;
    });
    const result = await runWithinLimits(spendingCoins(40), run);
    expect(result.structuredContent).toMatchObject({ error: { code: "WALLET_MISMATCH" } });
    expect(run).not.toHaveBeenCalled();
    expect(getSpendWindow().dailyUsd).toBe(0);
  });

  it("runs an approved write of unknown value, and can't count it", async () => {
    expect(await runWithinLimits(spending(null, { approval: true }), async () => done)).toBe(done);
    expect(getSpendWindow().dailyCount).toBe(0);
  });

  it("refuses a write of unknown value that nobody approves", async () => {
    const run = vi.fn();
    expect((await runWithinLimits(spending(null), run)).isError).toBe(true);
    expect(run).not.toHaveBeenCalled();
  });
});

describe("the reserve, when writes follow each other closely", () => {
  // 0.02 ETH is $60, and $10 of it are the reserve
  const send = (usd: number, run = async () => done) => runWithinLimits(spendingCoins(usd), run);
  const isRefused = (result: CallToolResult) => JSON.stringify(result).includes("MIN_RESERVE");

  beforeEach(() => {
    mocks.getBalance.mockResolvedValue(2n * 10n ** 16n);
  });

  it("holds for writes at the same time", async () => {
    const results = await Promise.all([send(27), send(27)]);
    expect(results.map(isRefused)).toEqual([false, true]);
  });

  it("holds while the chain doesn't show the first write yet", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    expect(isRefused(await send(27))).toBe(false);
    expect(isRefused((await checkLimits(spendingCoins(27))) ?? done)).toBe(true);
    expect(isRefused(await send(27))).toBe(true);
    // Other wallets have their own coins
    mocks.getWalletState.mockReturnValue({ address: "0xother" });
    const other = { ...spendingCoins(27), walletAddress: "0xother" };
    expect(isRefused(await runWithinLimits(other, async () => done))).toBe(false);

    // Later the balance on the chain counts again
    mocks.getWalletState.mockReturnValue({ address: WALLET });
    vi.advanceTimersByTime(2 * 60_000 + 1);
    expect(isRefused(await send(27))).toBe(false);
  });

  it("doesn't count the same coins twice once the chain shows them", async () => {
    await send(20);
    mocks.getBalance.mockResolvedValue((4n * 10n ** 16n) / 3n); // $40
    expect(isRefused(await send(25))).toBe(false);
  });

  it("notices coins that left the wallet some other way", async () => {
    await send(20);
    mocks.getBalance.mockResolvedValue(10n ** 16n); // $30
    expect(isRefused(await send(25))).toBe(true);
  });

  it("gets the coins of a failed write back", async () => {
    await send(27, async () => ({ ...done, isError: true }));
    expect(isRefused(await send(27))).toBe(false);
  });
});

describe("checkLimits", () => {
  it("refuses without spending any budget", async () => {
    expect((await checkLimits(spending(150)))?.isError).toBe(true);
    expect(await checkLimits(spending(40))).toBeNull();
    expect(getSpendWindow().dailyCount).toBe(0);
  });

  it("keeps the reserve on the chain where the coins are spent", async () => {
    expect(await checkLimits(spendingCoins(50))).toBeNull();
    expect(mocks.getPublicClientCached).toHaveBeenCalledWith(8453);

    // 0.02 ETH is $60
    mocks.getBalance.mockResolvedValue(2n * 10n ** 16n);
    const refusal = await checkLimits(spendingCoins(55));
    expect(JSON.stringify(refusal)).toContain("MIN_RESERVE");
  });

  it("refuses to spend coins when the balance can't be read", async () => {
    mocks.getBalance.mockRejectedValue(new Error("offline"));
    expect(JSON.stringify(await checkLimits(spendingCoins(50)))).toContain("BALANCE_UNKNOWN");
  });

  it("doesn't read the balance for tokens or exchange orders", async () => {
    await checkLimits(spending(50));
    await checkLimits(spending(50, { walletAddress: undefined }));
    expect(mocks.getBalance).not.toHaveBeenCalled();
  });
});
