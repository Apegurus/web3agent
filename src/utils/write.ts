import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { checkLimits, runWithinLimits } from "../policy/gate.js";
import { type Spend, quoteSpend } from "../policy/spend.js";
import type { OperationExecutor } from "../types/wallet.js";
import { confirmationQueue } from "../wallet/confirmation.js";
import { getWalletState } from "../wallet/persistence.js";
import { formatToolError, formatToolResponse } from "./errors.js";

export interface ExecuteWriteOptions {
  toolName: string;
  description: string;
  params: Record<string, unknown>;
  executor: OperationExecutor;
  /** What the write takes out of the wallet. The spending limits and the approval text use it. */
  spend: Spend;
  /** False for writes on an exchange account, which need no wallet. */
  usesWallet?: boolean;
}

const APPROVAL_CONTENT_LENGTH = 500;

/** One line that shows what a write contains, for approvals whose dollar value is unknown. */
export function showInApproval(content: unknown): string {
  const text = JSON.stringify(content);
  if (text.length <= APPROVAL_CONTENT_LENGTH) return text;
  return `${text.slice(0, APPROVAL_CONTENT_LENGTH)}… (cut, ${text.length} characters in total)`;
}

/**
 * The one way to run a write. It checks the spending limits, then queues the write for
 * approval, or runs it when approvals are off.
 *
 * The queue is a pause, not a security gate: the same caller can confirm immediately via
 * transaction_confirm.
 */
export async function executeWrite(options: ExecuteWriteOptions): Promise<CallToolResult> {
  const { toolName, params, executor, spend, usesWallet = true } = options;
  const walletState = getWalletState();
  if (usesWallet && walletState.mode === "read-only") {
    return formatToolError(
      "WALLET_READ_ONLY",
      `${toolName} requires an active wallet. Use wallet_generate or import a key first.`
    );
  }

  const walletAddress = usesWallet ? walletState.address : undefined;
  const quote = await quoteSpend(spend);
  const write = { toolName, quote, walletAddress, approval: confirmationQueue.enabled };
  if (!write.approval) return runWithinLimits(write, () => executor(params));

  const refusal = await checkLimits(write);
  if (refusal) return refusal;
  const { id, summary } = confirmationQueue.enqueue(
    toolName,
    quote.text ? `${options.description} (${quote.text})` : options.description,
    params,
    executor,
    walletAddress,
    spend
  );
  return formatToolResponse({
    status: "pending_confirmation",
    id,
    summary,
    estimatedUsd: quote.usd,
  });
}
