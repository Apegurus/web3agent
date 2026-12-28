import {
  type Account,
  BaseError,
  ExecutionRevertedError,
  type Hex,
  createPublicClient,
  encodeFunctionData,
  erc20Abi,
  withRetry,
} from "viem";
import { getChainById } from "../chains/registry.js";
import { createWalletClientForChain, getTransportForChain } from "../config/wallet-factory.js";
import { UNLIMITED } from "../policy/spend.js";

/** What UNI and COMP report for an allowance without a limit. */
const UNLIMITED_96_BITS = 2n ** 96n - 1n;

/** The block of the last change on each chain. */
const changedIn = new Map<number, bigint>();

interface AllowanceRequest {
  chainId: number;
  account: Account;
  token: Hex;
  spender: Hex;
  amount: bigint;
}

/** The nodes behind one address don't all know a new block at once, so it can take a few tries. */
function askAboutBlock<T>(ask: () => Promise<T>): Promise<T> {
  // A server that is silent makes each try take long, and other swaps and orders wait meanwhile
  const end = Date.now() + 15_000;
  return withRetry(ask, { delay: 1_000, retryCount: 15, shouldRetry: () => Date.now() < end });
}

async function raiseAllowance({ chainId, account, token, spender, amount }: AllowanceRequest) {
  const chain = getChainById(chainId);
  if (!chain) throw new Error(`Unsupported chain: ${chainId}`);
  const publicClient = createPublicClient({ chain, transport: getTransportForChain(chainId) });
  const walletClient = createWalletClientForChain(account, chainId);
  const erc20 = { address: token, abi: erc20Abi } as const;
  const approval = { ...erc20, functionName: "approve", account } as const;

  const readAllowance = (blockNumber: bigint) =>
    askAboutBlock(() =>
      publicClient.readContract({
        ...erc20,
        functionName: "allowance",
        args: [account.address, spender],
        blockNumber,
      })
    );

  /** Whether the token itself takes this approval. Throws when the node can't say. */
  const isAccepted = async (value: bigint, blockNumber: bigint) => {
    const data = encodeFunctionData({ ...approval, args: [spender, value] });
    const request = { account: account.address, to: token, data, blockNumber };
    try {
      const answer = await publicClient.call(request);
      // USDT and others answer with nothing. Only a clear "false" is a refusal.
      return !answer.data || BigInt(answer.data) !== 0n;
    } catch (e: unknown) {
      const refused =
        e instanceof BaseError && e.walk((cause) => cause instanceof ExecutionRevertedError);
      if (refused) return false;
      throw e;
    }
  };

  /** Changes the allowance, and throws unless the chain shows the change. */
  const change = async (from: bigint, to: bigint) => {
    const hash = await walletClient.writeContract({ ...approval, args: [spender, to], chain });
    process.stderr.write(`[orbs] Approval of ${to} units of ${token} sent: ${hash}\n`);
    const { status, blockNumber } = await publicClient.waitForTransactionReceipt({ hash });
    if (status !== "success") throw new Error(`Approval transaction ${hash} failed`);
    changedIn.set(chainId, blockNumber);

    // Some tokens refuse without an error, so only the result counts. It can be less than `to` when
    // an open order uses a part of it in the same block.
    const result = await readAllowance(blockNumber);
    if (to === 0n ? result > 0n : result <= from) {
      throw new Error(`Approval transaction ${hash} left the allowance at ${result}`);
    }
  };

  // A node that lags behind the last change would show the allowance from before it
  const newest = await publicClient.getBlockNumber();
  const changed = changedIn.get(chainId) ?? 0n;
  const block = newest > changed ? newest : changed;
  const allowance = await readAllowance(block);
  if (allowance >= UNLIMITED || allowance === UNLIMITED_96_BITS || amount === 0n) return;

  // Some tokens, such as USDT on Ethereum, only change an allowance that is zero
  const total = allowance + amount;
  const canChange = allowance === 0n || (await askAboutBlock(() => isAccepted(total, block)));
  if (canChange) return await change(allowance, total);
  try {
    await change(allowance, 0n);
    await change(0n, total);
  } catch (e: unknown) {
    throw new Error(
      `${token} only changes an allowance from zero, so the one for ${spender} had to be 0 before it could be ${total}. That failed, so it may be 0 now. Swaps and orders that are still open need ${allowance} of it. ${e}`
    );
  }
}

let lastChange: Promise<void> = Promise.resolve();

/**
 * Lets a contract take this much more of a token. Swaps and orders that aren't filled yet use the
 * same allowance, so the amount is added to it.
 *
 * ERC-20 only knows "set the allowance to", so an order that is filled between the reading and the
 * change leaves its amount allowed. Permit2 and Orbs take tokens only with a signature of the
 * wallet, so nobody can use that rest without a new swap or order.
 */
export function addAllowance(request: AllowanceRequest): Promise<void> {
  // One after another: two at once would read the same allowance, and one amount would be lost.
  const change = lastChange.then(() => raiseAllowance(request));
  lastChange = change.catch(() => undefined);
  return change;
}
