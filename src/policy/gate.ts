import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { type Address, formatEther, zeroAddress } from "viem";
import { getConfig } from "../config/env.js";
import { getPublicClientCached } from "../evm/services.js";
import { getTokenPriceUsd } from "../tokens/pricing.js";
import { formatToolError } from "../utils/errors.js";
import { getWalletState } from "../wallet/persistence.js";
import { resolvePolicy } from "./config.js";
import { evaluatePolicy } from "./engine.js";
import {
  commitReservation,
  getUsableBalance,
  releaseReservation,
  reserveCoins,
  reserveSpend,
} from "./spend-tracker.js";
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

function getUsableBalanceUsd(
  { quote, walletAddress }: LimitedWrite,
  chainBalanceUsd: number | null
) {
  if (!quote.native || chainBalanceUsd === null) return chainBalanceUsd;
  return getUsableBalance(`${quote.native.chainId}:${walletAddress}`, chainBalanceUsd);
}

function refuseOverLimit(
  { toolName, quote, approval }: LimitedWrite,
  walletBalanceUsd: number | null
): CallToolResult | null {
  const decision = evaluatePolicy(resolvePolicy(getConfig()), {
    toolName,
    usd: quote.usd,
    knownUsd: quote.knownUsd,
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

/** A write has to run with the wallet whose balance was checked. */
function refuseOtherWallet({ toolName, walletAddress }: LimitedWrite): CallToolResult | null {
  const active = getWalletState().address;
  if (!walletAddress || walletAddress.toLowerCase() === active?.toLowerCase()) return null;
  return formatToolError(
    "WALLET_MISMATCH",
    `${toolName} was checked for wallet ${walletAddress}, but the active wallet is now ${active ?? "unavailable"}. Nothing was sent. Please ask again.`
  );
}

/** The refusal to return to the caller, or null when the write is within the spending limits. */
export async function checkLimits(write: LimitedWrite): Promise<CallToolResult | null> {
  return refuseOverLimit(write, getUsableBalanceUsd(write, await getReserveBalanceUsd(write)));
}

/** Runs a write if the spending limits allow it, and counts its value when it succeeds. */
export async function runWithinLimits(
  write: LimitedWrite,
  run: () => Promise<CallToolResult>
): Promise<CallToolResult> {
  const { toolName, quote, walletAddress } = write;
  const chainBalanceUsd = await getReserveBalanceUsd(write);

  // Nothing may wait from here until the write runs: two writes would share one budget.
  const balanceUsd = getUsableBalanceUsd(write, chainBalanceUsd);
  const refusal = refuseOtherWallet(write) ?? refuseOverLimit(write, balanceUsd);
  if (refusal) return refusal;
  const reservation =
    quote.knownUsd > 0 ? reserveSpend(toolName, quote.knownUsd, walletAddress) : null;
  const finishCoins =
    quote.native && balanceUsd !== null
      ? reserveCoins(`${quote.native.chainId}:${walletAddress}`, balanceUsd, quote.native.usd)
      : null;

  let succeeded = false;
  try {
    const result = await run();
    succeeded = !result.isError;
    return result;
  } finally {
    finishCoins?.(succeeded);
    if (reservation !== null) {
      if (succeeded) commitReservation(reservation);
      else releaseReservation(reservation);
    }
  }
}
