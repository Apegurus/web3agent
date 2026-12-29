import {
  type RuleResult,
  evaluateDailyLimit,
  evaluateHourlyLimit,
  evaluateMinReserve,
  evaluateSingleTransactionLimit,
  evaluateX402Limit,
} from "./rules.js";
import { getSpendWindow } from "./spend-tracker.js";
import type { PolicyAction, PolicyDecision, SpendWindow, TreasuryPolicy } from "./types.js";

export interface PolicyEvaluationRequest {
  toolName: string;
  /** Dollar value. null when nobody can say, 0 when nothing but network fees leaves. */
  usd: number | null;
  /** The part of the value that is known. */
  knownUsd: number;
  /** The part paid in the chain's own coin, which the reserve protects. */
  nativeUsd: number;
  /** Balance of that coin. null when it could not be read. */
  walletBalanceUsd: number | null;
  /** True when the write waits for approval, or just got it. */
  approval: boolean;
}

function findBrokenRule(
  policy: TreasuryPolicy,
  { toolName, knownUsd, nativeUsd, walletBalanceUsd }: PolicyEvaluationRequest,
  spend: SpendWindow
): RuleResult | null {
  if (knownUsd === 0) return null;
  return (
    evaluateX402Limit(policy, knownUsd, toolName) ??
    evaluateSingleTransactionLimit(policy, knownUsd, toolName) ??
    evaluateHourlyLimit(policy, knownUsd, spend, toolName) ??
    evaluateDailyLimit(policy, knownUsd, spend, toolName) ??
    (nativeUsd > 0 ? evaluateMinReserve(policy, nativeUsd, walletBalanceUsd, toolName) : null)
  );
}

export function evaluatePolicy(
  policy: TreasuryPolicy,
  request: PolicyEvaluationRequest
): PolicyDecision {
  const { toolName, usd, approval } = request;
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

  const broken = findBrokenRule(policy, request, spend);
  if (broken) return decide(broken.action, broken.reasonCode, broken.message);

  if (usd !== null) return decide("allow", "ALLOWED", "Within the spending limits");
  return approval
    ? decide("allow", "VALUE_UNKNOWN", `${toolName}: value unknown, so it needs approval`)
    : decide(
        "deny",
        "VALUE_UNKNOWN",
        `${toolName}: nobody can say how much it takes, so the spending limits can't be checked. With approvals on (CONFIRM_WRITES=true) it would ask instead.`
      );
}
