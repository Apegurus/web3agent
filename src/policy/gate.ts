import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Address } from "viem";
import { getConfig } from "../config/env.js";
import { getPublicClientCached } from "../evm/services.js";
import { formatToolError } from "../utils/errors.js";
import { getWalletState } from "../wallet/persistence.js";
import { withSigningTime } from "../wallet/signing-time.js";
import { getUsableCoins, setCoinsAside } from "./coin-ledger.js";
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

/** The chain's own coins in the wallet, for a write that spends some. null when nobody can say. */
async function readCoins({ quote, walletAddress }: LimitedWrite): Promise<bigint | null> {
  if (!quote.native || !walletAddress) return null;
  try {
    const client = getPublicClientCached(quote.native.chainId);
    return await client.getBalance({ address: walletAddress as Address });
  } catch (e: unknown) {
    process.stderr.write(`[policy] Could not read the wallet balance: ${e}\n`);
    return null;
  }
}

function getLedgerName({ quote, walletAddress }: LimitedWrite): string {
  return `${quote.native?.chainId}:${walletAddress?.toLowerCase()}`;
}

/** What the wallet can still spend of the chain's own coin, at the price of the quote. */
function getUsableUsd(write: LimitedWrite, coins: bigint | null): number | null {
  const { native } = write.quote;
  if (!native || coins === null) return null;
  const usable = getUsableCoins(getLedgerName(write), coins);
  return (Number(usable) / Number(native.amount)) * native.usd;
}

function refuseOverLimit(write: LimitedWrite, coins: bigint | null): CallToolResult | null {
  const { toolName, quote, approval } = write;
  const decision = evaluatePolicy(resolvePolicy(getConfig()), {
    toolName,
    usd: quote.usd,
    knownUsd: quote.knownUsd,
    nativeUsd: quote.native?.usd ?? 0,
    walletBalanceUsd: getUsableUsd(write, coins),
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
  return refuseOverLimit(write, await readCoins(write));
}

/** Runs a write if the spending limits allow it, and counts its value when it succeeds. */
export async function runWithinLimits(
  write: LimitedWrite,
  run: () => Promise<CallToolResult>
): Promise<CallToolResult> {
  const { toolName, quote, walletAddress } = write;
  const coins = await readCoins(write);

  // Nothing may wait from here until the write runs: two writes would share one budget.
  const refusal = refuseOtherWallet(write) ?? refuseOverLimit(write, coins);
  if (refusal) return refusal;
  const reservation =
    quote.knownUsd > 0 ? reserveSpend(toolName, quote.knownUsd, walletAddress) : null;
  const finishCoins =
    quote.native && walletAddress
      ? setCoinsAside(getLedgerName(write), coins, BigInt(quote.native.amount))
      : null;

  let succeeded = false;
  try {
    const result = await withSigningTime(run);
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
