import {
  evaluateDailyLimit,
  evaluateHourlyLimit,
  evaluateMinReserve,
  evaluateSingleTransactionLimit,
  evaluateX402Limit,
} from "./rules.js";
import { getSpendWindow } from "./spend-tracker.js";
import type { PolicyAction, PolicyDecision, TreasuryPolicy } from "./types.js";

export interface PolicyEvaluationRequest {
  toolName: string;
  /** Dollar value. null when it is unknown, 0 when nothing but network fees leaves. */
  usd: number | null;
  /** The part paid in the chain's own coin, which the reserve protects. */
  nativeUsd: number;
  /** Balance of that coin. null when it could not be read. */
  walletBalanceUsd: number | null;
  /** True when the write waits for approval, or just got it. */
  approval: boolean;
}

export function evaluatePolicy(
  policy: TreasuryPolicy,
  request: PolicyEvaluationRequest
): PolicyDecision {
  const { toolName, usd, nativeUsd, walletBalanceUsd, approval } = request;
  const spend = getSpendWindow();
  const decide = (action: PolicyAction, reasonCode: string, message: string): PolicyDecision => ({
    action,
    reasonCode,
    message,
    toolName,
    currentSpend: spend,
    appliedPolicy: policy,
  });

  if (!policy.enabled) return decide("allow", "POLICY_DISABLED", "Spending limits are off");
  if (usd === 0) return decide("allow", "NO_SPEND", `${toolName}: spends network fees at most`);
  if (usd === null) {
    return approval
      ? decide("allow", "VALUE_UNKNOWN", `${toolName}: value unknown, so it needs approval`)
      : decide(
          "deny",
          "VALUE_UNKNOWN",
          `${toolName}: its dollar value is unknown, so the spending limits can't be checked. With approvals on (CONFIRM_WRITES=true) it would ask instead.`
        );
  }

  const broken =
    evaluateX402Limit(policy, usd, toolName) ??
    evaluateSingleTransactionLimit(policy, usd, toolName) ??
    evaluateHourlyLimit(policy, usd, spend, toolName) ??
    evaluateDailyLimit(policy, usd, spend, toolName) ??
    (nativeUsd > 0 ? evaluateMinReserve(policy, nativeUsd, walletBalanceUsd, toolName) : null);
  if (broken) return decide(broken.action, broken.reasonCode, broken.message);

  return decide("allow", "ALLOWED", "Within the spending limits");
}
