import { AsyncLocalStorage } from "node:async_hooks";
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
  const text = JSON.stringify(content) ?? "nothing";
  if (text.length <= APPROVAL_CONTENT_LENGTH) return text;
  return `${text.slice(0, APPROVAL_CONTENT_LENGTH)}… (cut, ${text.length} characters in total)`;
}

/** Whether approvals were on when the current tool call started. */
const approvalAtStart = new AsyncLocalStorage<boolean>();

/**
 * Runs a tool call whose writes follow the approval setting of this moment. The call can take a
 * while, and somebody may turn approvals on or off meanwhile.
 */
export function withApprovalSetting<T>(call: () => Promise<T>): Promise<T> {
  return approvalAtStart.run(confirmationQueue.enabled, call);
}

function approvalsChanged(toolName: string): CallToolResult {
  return formatToolError(
    "APPROVALS_CHANGED",
    `Approvals were turned on or off while ${toolName} was being checked. Nothing was queued or sent. Please ask again.`
  );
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
  if (spend.kind === "tokens" && !spend.amounts.every(({ amount }) => /^\d+$/.test(amount))) {
    return formatToolError(
      "INVALID_PARAMS",
      `${toolName}: a token amount has to be a whole number in the token's smallest unit, for example 1000000 for 1 USDC.`
    );
  }

  const walletState = getWalletState();
  if (usesWallet && walletState.mode === "read-only") {
    return formatToolError(
      "WALLET_READ_ONLY",
      `${toolName} requires an active wallet. Use wallet_generate or import a key first.`
    );
  }

  const walletAddress = usesWallet ? walletState.address : undefined;
  const approval = approvalAtStart.getStore() ?? confirmationQueue.enabled;
  const quote = await quoteSpend(spend);
  const write = { toolName, quote, walletAddress, approval };
  if (!approval) {
    return runWithinLimits(write, async () =>
      confirmationQueue.enabled ? approvalsChanged(toolName) : executor(params)
    );
  }

  const refusal = await checkLimits(write);
  if (refusal) return refusal;
  const { queued, id, summary } = confirmationQueue.enqueue(
    toolName,
    quote.text ? `${options.description} (${quote.text})` : options.description,
    params,
    executor,
    walletAddress,
    spend,
    quote
  );
  if (!queued) return approvalsChanged(toolName);
  return formatToolResponse({
    status: "pending_confirmation",
    id,
    summary,
    estimatedUsd: quote.usd,
  });
}
