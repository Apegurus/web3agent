import { beforeEach, describe, expect, it } from "vitest";
import { type PolicyEvaluationRequest, evaluatePolicy } from "../../src/policy/engine.js";
import {
  commitReservation,
  reserveSpend,
  resetSpendRecords,
} from "../../src/policy/spend-tracker.js";
import { DEFAULT_TREASURY_POLICY, type TreasuryPolicy } from "../../src/policy/types.js";

/** Decides on a $50 token transfer without approval, unless the test changes that. */
function decide(
  request: Partial<PolicyEvaluationRequest> = {},
  limits: Partial<TreasuryPolicy> = {}
) {
  const { usd = 50 } = request;
  return evaluatePolicy(
    { ...DEFAULT_TREASURY_POLICY, ...limits },
    {
      toolName: "evm_transfer_erc20",
      usd,
      knownUsd: usd ?? 0,
      nativeUsd: 0,
      walletBalanceUsd: null,
      approval: false,
      ...request,
    }
  );
}

function spendEarlier(usd: number) {
  commitReservation(reserveSpend("evm_transfer_erc20", usd));
}

beforeEach(() => {
  resetSpendRecords();
});

describe("evaluatePolicy", () => {
  it("allows a write within the limits and reports what it checked", () => {
    expect(decide()).toEqual({
      action: "allow",
      reasonCode: "ALLOWED",
      message: "Within the spending limits",
      toolName: "evm_transfer_erc20",
      currentSpend: { hourlyUsd: 0, dailyUsd: 0, hourlyCount: 0, dailyCount: 0 },
      appliedPolicy: DEFAULT_TREASURY_POLICY,
    });
  });

  it.each([99_999, null])("allows a value of %s when the limits are off", (usd) => {
    expect(decide({ usd }, { enabled: false })).toMatchObject({
      action: "allow",
      reasonCode: "POLICY_DISABLED",
    });
  });

  it("allows a write that costs only network fees when the budget is used up", () => {
    spendEarlier(500);
    expect(decide({ usd: 0 })).toMatchObject({ action: "allow", reasonCode: "NO_SPEND" });
  });

  it("allows an unknown value when the write needs approval", () => {
    expect(decide({ usd: null, approval: true })).toMatchObject({
      action: "allow",
      reasonCode: "VALUE_UNKNOWN",
    });
  });

  it("refuses an unknown value when nobody approves it", () => {
    const decision = decide({ usd: null });
    expect(decision).toMatchObject({ action: "deny", reasonCode: "VALUE_UNKNOWN" });
    expect(decision.message).toContain("CONFIRM_WRITES=true");
  });

  it.each([
    { knownUsd: 150, spent: 0, reasonCode: "SINGLE_TX_LIMIT" },
    { knownUsd: 60, spent: 480, reasonCode: "HOURLY_LIMIT" },
    { knownUsd: 60, spent: 0, reasonCode: "VALUE_UNKNOWN" },
  ])(
    "counts the known $knownUsd dollars of an unknown value: $reasonCode",
    ({ knownUsd, spent, reasonCode }) => {
      spendEarlier(spent);
      const decision = decide({ usd: null, knownUsd, approval: true });
      expect(decision.reasonCode).toBe(reasonCode);
      expect(decision.action).toBe(reasonCode === "VALUE_UNKNOWN" ? "allow" : "deny");
    }
  );

  it.each([Number.NaN, Number.POSITIVE_INFINITY])("refuses a value of %s", (usd) => {
    expect(decide({ usd, approval: true }).action).toBe("deny");
  });

  it("refuses a write above the limit for one transaction", () => {
    const decision = decide({ usd: 150, approval: true });
    expect(decision).toMatchObject({ action: "deny", reasonCode: "SINGLE_TX_LIMIT" });
    expect(decision.message).toContain("evm_transfer_erc20");
  });

  it("refuses a write that doesn't fit in the hourly budget", () => {
    spendEarlier(480);
    const decision = decide();
    expect(decision).toMatchObject({ action: "deny", reasonCode: "HOURLY_LIMIT" });
    expect(decision.currentSpend.hourlyUsd).toBe(480);
  });

  it("refuses a write that doesn't fit in the daily budget", () => {
    spendEarlier(150);
    const decision = decide({ usd: 100 }, { maxHourlyUsd: 99_999, maxDailyUsd: 200 });
    expect(decision).toMatchObject({ action: "deny", reasonCode: "DAILY_LIMIT" });
    expect(decision.currentSpend.dailyUsd).toBe(150);
  });

  it("has a lower limit for paid web requests only", () => {
    expect(decide({ toolName: "x402_fetch", usd: 10 }).reasonCode).toBe("X402_LIMIT");
    expect(decide({ toolName: "x402_fetch", usd: 3 }).reasonCode).toBe("ALLOWED");
    expect(decide({ usd: 10 }).reasonCode).toBe("ALLOWED");
  });
});

describe("evaluatePolicy: the reserve in the chain's own coin", () => {
  it.each([
    { nativeUsd: 50, walletBalanceUsd: 100, reasonCode: "ALLOWED" },
    { nativeUsd: 95, walletBalanceUsd: 100, reasonCode: "MIN_RESERVE" },
    { nativeUsd: 50, walletBalanceUsd: null, reasonCode: "BALANCE_UNKNOWN" },
  ])("decides $reasonCode", ({ nativeUsd, walletBalanceUsd, reasonCode }) => {
    expect(decide({ usd: nativeUsd, nativeUsd, walletBalanceUsd }).reasonCode).toBe(reasonCode);
  });

  it("holds when the rest of the value is unknown", () => {
    const write = { usd: null, knownUsd: 30, nativeUsd: 30, approval: true };
    expect(decide({ ...write, walletBalanceUsd: 35 }).reasonCode).toBe("MIN_RESERVE");
    expect(decide({ ...write, walletBalanceUsd: 100 }).reasonCode).toBe("VALUE_UNKNOWN");
  });

  it("doesn't count tokens", () => {
    expect(decide({ usd: 95, walletBalanceUsd: 0 }).reasonCode).toBe("ALLOWED");
  });
});
