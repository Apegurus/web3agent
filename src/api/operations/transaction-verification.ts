import {
  type Hex,
  type PublicClient,
  type Transaction,
  TransactionNotFoundError,
  type TransactionReceipt,
  TransactionReceiptNotFoundError,
} from "viem";
import { createPublicClientForRuntimeChain } from "../../operations/chain-access.js";
import { Web3AgentError } from "../errors.js";
import type { OperationActionResult, PreparedTransactionAction } from "../types.js";

/** The node doesn't know the transaction, or knows it but not from a block yet. */
function isUnconfirmed(error: unknown): boolean {
  return (
    error instanceof TransactionReceiptNotFoundError || error instanceof TransactionNotFoundError
  );
}

/** Reads a transaction from a block. A server that is behind can know it without its block. */
export async function getMinedTransaction(client: PublicClient, hash: Hex): Promise<Transaction> {
  const transaction = await client.getTransaction({ hash });
  if (transaction.blockHash === null) throw new TransactionNotFoundError({ hash });
  return transaction;
}

/** The error for a transaction that should be confirmed but couldn't be checked. */
export function toVerificationError(
  actionId: string,
  txHash: string,
  error: unknown
): Web3AgentError {
  if (error instanceof Web3AgentError) return error;
  if (isUnconfirmed(error)) {
    return new Web3AgentError({
      code: "TRANSACTION_PENDING",
      message: `The transaction of action ${actionId} (${txHash}) isn't confirmed yet. Don't send it again. Try again when it is confirmed.`,
      cause: error,
    });
  }
  return new Web3AgentError({
    code: "INVALID_PARAMS",
    message: `Failed to verify transaction result for action ${actionId}`,
    cause: error,
  });
}

export async function getConfirmedReceipt(
  action: PreparedTransactionAction,
  result: Extract<OperationActionResult, { type: "transaction" }>
): Promise<TransactionReceipt> {
  const publicClient = createPublicClientForRuntimeChain(action.tx.chainId);

  try {
    const receipt = await publicClient.getTransactionReceipt({
      hash: result.txHash as Hex,
    });
    if (receipt.status !== "success") {
      throw new Web3AgentError({
        code: "INVALID_PARAMS",
        message: `Action result ${action.id} must reference a successful confirmed transaction`,
      });
    }

    if (receipt.to && receipt.to.toLowerCase() !== action.tx.to.toLowerCase()) {
      throw new Web3AgentError({
        code: "INVALID_PARAMS",
        message: `Action result ${action.id} transaction target does not match the prepared action`,
      });
    }

    const transaction = await getMinedTransaction(publicClient, result.txHash as Hex);
    const expectedFrom = action.tx.from?.toLowerCase();
    const expectedData = action.tx.data?.toLowerCase();
    const expectedValue = BigInt(action.tx.value ?? "0");
    if (
      (expectedFrom !== undefined && transaction.from.toLowerCase() !== expectedFrom) ||
      !transaction.to ||
      transaction.to.toLowerCase() !== action.tx.to.toLowerCase() ||
      (expectedData !== undefined && transaction.input.toLowerCase() !== expectedData) ||
      transaction.value !== expectedValue
    ) {
      throw new Web3AgentError({
        code: "INVALID_PARAMS",
        message: `Action result ${action.id} transaction does not match the prepared sender, target, calldata, or value`,
      });
    }

    return receipt;
  } catch (error: unknown) {
    throw toVerificationError(action.id, result.txHash, error);
  }
}
