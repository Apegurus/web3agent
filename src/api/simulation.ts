import { type Hex, type PublicClient, numberToHex } from "viem";
import { createPublicClientForRuntimeChain } from "../operations/chain-access.js";
import {
  assertAddress,
  assertChainSupported,
  assertHex,
  parseBigIntString,
} from "../operations/validation.js";
import { normalizeAddress } from "../utils/address.js";
import { Web3AgentError } from "./errors.js";
import { transactionSimulateSchema } from "./schemas.js";
import { decodeFallbackBalanceChanges } from "./simulation/fallback-decoder.js";
import {
  type TraceCallNode,
  addAggregatedChange,
  collectTraceChanges,
  extractErrorMessage,
  getCachedTraceSupport,
  isDebugTraceUnsupported,
  isUsableTrace,
  resolveBalanceChanges,
  setCachedTraceSupport,
} from "./simulation/trace-support.js";
import type { SimulateTransactionInput, SimulationResult } from "./types.js";
import { parseInput } from "./validation.js";

export {
  clearTraceSupportCache,
  isUsableTrace,
  parseNumericValue,
} from "./simulation/trace-support.js";

/** Balance changes from the node's trace of the transaction. null when it has none to offer. */
async function traceChanges(
  publicClient: PublicClient,
  chainId: number,
  tx: { account: Hex; to: Hex; data: Hex; value: bigint }
): Promise<Map<string, bigint> | null> {
  if (getCachedTraceSupport(chainId) === false) return null;
  const debugClient = publicClient as unknown as {
    request: (args: { method: string; params: unknown[] }) => Promise<unknown>;
  };
  try {
    const trace = (await debugClient.request({
      method: "debug_traceCall",
      params: [
        {
          from: tx.account,
          to: tx.to,
          data: tx.data,
          ...(tx.value > 0n ? { value: numberToHex(tx.value) } : {}),
        },
        "latest",
        { tracer: "callTracer", tracerConfig: { withLog: true } },
      ],
    })) as TraceCallNode;
    if (trace.error) return null;

    const usable = isUsableTrace(trace);
    setCachedTraceSupport(chainId, usable);
    if (!usable) return null;
    const changes = new Map<string, bigint>();
    // What the transaction itself sends is known, whatever the node says about it
    const sent = { type: "CALL", from: tx.account, to: tx.to, value: numberToHex(tx.value) };
    collectTraceChanges({ ...trace, ...sent }, normalizeAddress(tx.account), changes);
    return changes;
  } catch (error: unknown) {
    // Public servers refuse traces in many different ways
    if (isDebugTraceUnsupported(error)) setCachedTraceSupport(chainId, false);
    return null;
  }
}

export async function simulateTransaction(
  params: SimulateTransactionInput
): Promise<SimulationResult> {
  const input = parseInput(transactionSimulateSchema, params);
  assertChainSupported(input.chainId);

  const publicClient = createPublicClientForRuntimeChain(input.chainId);
  const tx = {
    account: assertAddress(input.from, "from"),
    to: assertAddress(input.to, "to"),
    data: assertHex(input.data, "data"),
    value: input.value ? parseBigIntString(input.value, "value") : 0n,
  };
  const decodedTx = {
    from: tx.account,
    to: tx.to,
    data: tx.data,
    value: tx.value,
  };

  let gasEstimate: bigint;
  try {
    gasEstimate = await publicClient.estimateGas(tx);
  } catch (error: unknown) {
    throw new Web3AgentError({
      code: "SIMULATION_REVERT",
      message: extractErrorMessage(error),
      cause: error,
    });
  }

  const traced = await traceChanges(publicClient, input.chainId, tx);
  if (traced) {
    return {
      success: true,
      gasEstimate: gasEstimate.toString(),
      balanceChanges: resolveBalanceChanges(input.chainId, traced),
      balanceChangesSource: "trace",
    };
  }

  // Without a trace, this finds out whether the transaction works, and if not, why
  try {
    await publicClient.call(tx);
  } catch (error: unknown) {
    throw new Web3AgentError({
      code: "SIMULATION_REVERT",
      message: extractErrorMessage(error),
      cause: error,
    });
  }

  const changes = new Map<string, bigint>();
  try {
    for (const change of decodeFallbackBalanceChanges(decodedTx)) {
      addAggregatedChange(changes, change.token, change.direction, change.amount);
    }
  } catch (error: unknown) {
    throw new Web3AgentError({
      code: "SIMULATION_ERROR",
      message: extractErrorMessage(error),
      cause: error,
    });
  }

  return {
    success: true,
    gasEstimate: gasEstimate.toString(),
    balanceChanges: resolveBalanceChanges(input.chainId, changes),
    balanceChangesSource: "fallback",
  };
}
