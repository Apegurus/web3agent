import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getBalance: vi.fn(), getPublicClientCached: vi.fn() }));

vi.mock("../../src/config/env.js", () => ({ getConfig: () => ({}) }));
vi.mock("../../src/policy/config.js", async () => {
  const { DEFAULT_TREASURY_POLICY } = await import("../../src/policy/types.js");
  return { resolvePolicy: () => DEFAULT_TREASURY_POLICY };
});
vi.mock("../../src/evm/services.js", () => ({
  getPublicClientCached: mocks.getPublicClientCached,
}));
vi.mock("../../src/tokens/pricing.js", () => ({ getTokenPriceUsd: async () => 3000 }));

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
    quote: { usd, text: "" },
    walletAddress: WALLET,
    approval: false,
    ...write,
  };
}

function spendingCoins(usd: number) {
  return spending(usd, { quote: { usd, native: { chainId: 8453, usd }, text: "" } });
}

beforeEach(() => {
  resetSpendRecords();
  vi.clearAllMocks();
  mocks.getPublicClientCached.mockReturnValue({ getBalance: mocks.getBalance });
  mocks.getBalance.mockResolvedValue(10n ** 18n);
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
