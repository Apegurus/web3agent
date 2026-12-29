import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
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
vi.mock("../../src/wallet/persistence.js", () => ({ getWalletState: mocks.getWalletState }));

import { type LimitedWrite, checkLimits, runWithinLimits } from "../../src/policy/gate.js";
import {
  getRecentRecords,
  getSpendWindow,
  resetSpendRecords,
} from "../../src/policy/spend-tracker.js";
import { limitSigningTime } from "../../src/wallet/signing-time.js";

let wallet = "";
let walletCount = 0;
const done: CallToolResult = { content: [{ type: "text", text: "{}" }], isError: false };

function spending(usd: number | null, write: Partial<LimitedWrite> = {}): LimitedWrite {
  return {
    toolName: "evm_transfer_erc20",
    quote: { usd, knownUsd: usd ?? 0, priced: [], text: "" },
    walletAddress: wallet,
    approval: false,
    ...write,
  };
}

function spendingCoins(usd: number, price = 3000) {
  const native = { chainId: 8453, amount: parseEther(String(usd / price)).toString(), usd };
  return spending(usd, { quote: { usd, knownUsd: usd, priced: ["coin"], native, text: "" } });
}

beforeEach(() => {
  resetSpendRecords();
  vi.clearAllMocks();
  // What a wallet spent is remembered for a while, so each test takes a new one
  walletCount += 1;
  wallet = `0x${walletCount.toString(16).padStart(40, "a")}`;
  mocks.getPublicClientCached.mockReturnValue({ getBalance: mocks.getBalance });
  mocks.getBalance.mockResolvedValue(10n ** 18n);
  mocks.getWalletState.mockReturnValue({ address: wallet });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("runWithinLimits", () => {
  it("lets a write sign for ten minutes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const account = limitSigningTime(privateKeyToAccount(generatePrivateKey()));
    const signAfter = (minutes: number) =>
      runWithinLimits(spending(1), async () => {
        vi.advanceTimersByTime(minutes * 60_000);
        await account.signMessage?.({ message: "hello" });
        return done;
      });
    expect(await signAfter(9)).toBe(done);
    await expect(signAfter(10)).rejects.toThrow("more than 10 minutes ago");
    expect(getRecentRecords()).toHaveLength(1);
  });

  it("counts what a write spends when it succeeds", async () => {
    expect(await runWithinLimits(spending(40), async () => done)).toBe(done);
    expect(getRecentRecords()).toMatchObject([
      { toolName: "evm_transfer_erc20", estimatedUsd: 40, walletAddress: wallet },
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
    const quote = { usd: null, knownUsd: 30, priced: ["coin"], text: "" };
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
  const send = (write: LimitedWrite, run = async () => done) => runWithinLimits(write, run);
  const isRefused = (result: CallToolResult | null) =>
    JSON.stringify(result).includes("MIN_RESERVE");

  beforeEach(() => {
    mocks.getBalance.mockResolvedValue(parseEther("0.02"));
  });

  it("holds for writes at the same time", async () => {
    const results = await Promise.all([send(spendingCoins(27)), send(spendingCoins(27))]);
    expect(results.map(isRefused)).toEqual([false, true]);
  });

  it("holds while the chain doesn't show the first write yet", async () => {
    expect(isRefused(await send(spendingCoins(27)))).toBe(false);
    expect(isRefused(await checkLimits(spendingCoins(27)))).toBe(true);
    expect(isRefused(await send(spendingCoins(27)))).toBe(true);
    // The same wallet in another spelling
    const walletAddress = wallet.toUpperCase().replace("0X", "0x");
    expect(isRefused(await send({ ...spendingCoins(27), walletAddress }))).toBe(true);
  });

  it("holds when the price falls meanwhile", async () => {
    await send(spendingCoins(27)); // 0.009 ETH
    // 0.008 ETH more would leave 0.003 ETH. They were worth $9 before and are $8.10 now.
    expect(isRefused(await send(spendingCoins(21.6, 2700)))).toBe(true);
  });

  it("holds when the first write had no price", async () => {
    const { native } = spendingCoins(27).quote;
    const unpriced = { usd: null, knownUsd: 0, priced: [], text: "" };
    const quote = { ...unpriced, native: native && { ...native, usd: 0 } };
    await send(spending(null, { quote, approval: true }));
    expect(isRefused(await send(spendingCoins(27)))).toBe(true);
  });

  it("holds when nobody knew the price or the balance at the first write", async () => {
    const { native } = spendingCoins(27).quote;
    const unpriced = { usd: null, knownUsd: 0, priced: [], text: "" };
    const quote = { ...unpriced, native: native && { ...native, usd: 0 } };
    mocks.getBalance.mockRejectedValueOnce(new Error("offline"));
    expect(await send(spending(null, { quote, approval: true }))).toBe(done);
    expect(isRefused(await checkLimits(spendingCoins(27)))).toBe(true);
    expect(isRefused(await send(spendingCoins(27)))).toBe(true);
  });

  it("holds while a write is still running", async () => {
    let finish = (_result: CallToolResult): void => undefined;
    const running = new Promise<CallToolResult>((resolve) => {
      finish = resolve;
    });
    const first = send(spendingCoins(27), () => running);
    expect(isRefused(await send(spendingCoins(27)))).toBe(true);
    finish({ ...done, isError: true });
    await first;
    // It failed, so its coins are there again
    expect(isRefused(await send(spendingCoins(27)))).toBe(false);
  });

  it("goes by the chain when that shows less", async () => {
    await send(spendingCoins(20));
    mocks.getBalance.mockResolvedValue(parseEther("0.0134")); // $40
    expect(isRefused(await checkLimits(spendingCoins(25)))).toBe(false);
    mocks.getBalance.mockResolvedValue(parseEther("0.01")); // $30
    expect(isRefused(await checkLimits(spendingCoins(25)))).toBe(true);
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
