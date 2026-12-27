import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { type Address, formatEther, zeroAddress } from "viem";
import { getConfig } from "../config/env.js";
import { getPublicClientCached } from "../evm/services.js";
import { getTokenPriceUsd } from "../tokens/pricing.js";
import { formatToolError } from "../utils/errors.js";
import { resolvePolicy } from "./config.js";
import { evaluatePolicy } from "./engine.js";
import { commitReservation, releaseReservation, reserveSpend } from "./spend-tracker.js";
import type { SpendQuote } from "./spend.js";

export interface LimitedWrite {
  toolName: string;
  quote: SpendQuote;
  walletAddress?: string;
  /** True when the write waits for approval, or just got it. */
  approval: boolean;
}

async function getReserveBalanceUsd({ quote, walletAddress }: LimitedWrite) {
  if (!quote.native || !walletAddress) return null;
  const { chainId } = quote.native;
  try {
    const [balance, price] = await Promise.all([
      getPublicClientCached(chainId).getBalance({ address: walletAddress as Address }),
      getTokenPriceUsd(zeroAddress, chainId),
    ]);
    return price === null ? null : Number(formatEther(balance)) * price;
  } catch (e: unknown) {
    process.stderr.write(`[policy] Could not read the wallet balance: ${e}\n`);
    return null;
  }
}

function refuseOverLimit(
  { toolName, quote, approval }: LimitedWrite,
  walletBalanceUsd: number | null
): CallToolResult | null {
  const decision = evaluatePolicy(resolvePolicy(getConfig()), {
    toolName,
    usd: quote.usd,
    nativeUsd: quote.native?.usd ?? 0,
    walletBalanceUsd,
    approval,
  });
  if (decision.action !== "deny") return null;

  const { maxSingleTransactionUsd, maxHourlyUsd, maxDailyUsd } = decision.appliedPolicy;
  return formatToolError("POLICY_DENIED", decision.message, {
    reasonCode: decision.reasonCode,
    currentSpend: decision.currentSpend,
    limits: { maxSingleTransactionUsd, maxHourlyUsd, maxDailyUsd },
  });
}

/** The refusal to return to the caller, or null when the write is within the spending limits. */
export async function checkLimits(write: LimitedWrite): Promise<CallToolResult | null> {
  return refuseOverLimit(write, await getReserveBalanceUsd(write));
}

/** Runs a write if the spending limits allow it, and counts its value when it succeeds. */
export async function runWithinLimits(
  write: LimitedWrite,
  run: () => Promise<CallToolResult>
): Promise<CallToolResult> {
  const walletBalanceUsd = await getReserveBalanceUsd(write);
  // Nothing may wait between the check and the reservation: two writes would share one budget.
  const refusal = refuseOverLimit(write, walletBalanceUsd);
  if (refusal) return refusal;
  const reservation = write.quote.usd
    ? reserveSpend(write.toolName, write.quote.usd, write.walletAddress)
    : null;

  let succeeded = false;
  try {
    const result = await run();
    succeeded = !result.isError;
    return result;
  } finally {
    if (reservation !== null) {
      if (succeeded) commitReservation(reservation);
      else releaseReservation(reservation);
    }
  }
}
