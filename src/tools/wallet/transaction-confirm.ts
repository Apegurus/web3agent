import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { runWithinLimits } from "../../policy/gate.js";
import { quoteSpend } from "../../policy/spend.js";
import type { PendingOperation } from "../../types/wallet.js";
import { formatToolError } from "../../utils/errors.js";
import { validateInput } from "../../utils/validation.js";
import { confirmationQueue } from "../../wallet/confirmation.js";
import { getExecutionAuditMetadata } from "../../wallet/execution-metadata.js";
import { getWalletState } from "../../wallet/persistence.js";
import { transactionConfirmSchema } from "./schemas.js";

function expiredError(id: string): CallToolResult {
  return formatToolError(
    "OPERATION_EXPIRED",
    `Operation ${id} was confirmed after TTL expiry and will not be executed.`
  );
}

function walletMismatchError({ id, walletAddress }: PendingOperation): CallToolResult | null {
  const active = getWalletState().address;
  if (!walletAddress || walletAddress.toLowerCase() === active?.toLowerCase()) return null;
  return formatToolError(
    "WALLET_MISMATCH",
    `Operation ${id} was queued for wallet ${walletAddress} but active wallet is ${active ?? "unavailable"}. Deny this operation and re-submit.`
  );
}

async function claimAndExecute(operation: PendingOperation): Promise<CallToolResult> {
  const { id } = operation;
  const claim = await confirmationQueue.claimForExecution(id);
  if (!claim) return formatToolError("NOT_FOUND", `No pending operation with ID: ${id}`);
  if (claim.stale) {
    confirmationQueue.expire(id);
    return expiredError(id);
  }

  const mismatch = walletMismatchError(operation);
  if (mismatch) {
    await confirmationQueue.releaseExecuting(id);
    return mismatch;
  }

  try {
    const result = await claim.operation.executor(operation.params);
    if (result.isError) {
      confirmationQueue.fail(id);
      return result;
    }
    const auditMetadata = getExecutionAuditMetadata(result);
    if (auditMetadata) confirmationQueue.complete(id, auditMetadata);
    else confirmationQueue.complete(id);
    return result;
  } catch (e: unknown) {
    confirmationQueue.fail(id);
    throw e;
  }
}

export async function transactionConfirm(params: Record<string, unknown>): Promise<CallToolResult> {
  try {
    const v = validateInput(transactionConfirmSchema, params);
    if (!v.success) return v.error;
    const { id } = v.data;

    const operation = confirmationQueue.list().find((entry) => entry.id === id);
    if (!operation) {
      return formatToolError("NOT_FOUND", `No pending operation with ID: ${id}`);
    }
    if (Date.now() - operation.createdAt.getTime() > operation.ttlMs) {
      confirmationQueue.pruneExpired();
      return expiredError(id);
    }

    if (operation.walletAddress && getWalletState().mode === "read-only") {
      return formatToolError(
        "WALLET_READ_ONLY",
        "transaction_confirm requires an active wallet. Activate a wallet first."
      );
    }
    const mismatch = walletMismatchError(operation);
    if (mismatch) return mismatch;

    // Prices and the remaining budget may have changed since the write was queued.
    const quote = await quoteSpend(operation.spend);
    return await runWithinLimits(
      { toolName: operation.type, quote, walletAddress: operation.walletAddress, approval: true },
      () => claimAndExecute(operation)
    );
  } catch (err: unknown) {
    return formatToolError("CONFIRM_FAILED", err instanceof Error ? err.message : "Unknown error");
  }
}
