import {
  type Account,
  BaseError,
  ExecutionRevertedError,
  type Hex,
  createPublicClient,
  encodeFunctionData,
  erc20Abi,
} from "viem";
import { getChainById } from "../chains/registry.js";
import { createWalletClientForChain, getTransportForChain } from "../config/wallet-factory.js";
import { UNLIMITED } from "../policy/spend.js";
import { countSentTransactions } from "../wallet/sent-transactions.js";
import { withSigningTime } from "../wallet/signing-time.js";
import { hasRunOut } from "./spot-prepare.js";

/** How long to repeat a question. */
const ASKING_MS = 15_000;

/** How long to wait for the wallet's earlier transactions. A dropped one counts for 3 minutes. */
const WAITING_MS = 3.5 * 60_000;
const WAITED_TOO_LONG =
  "Another transaction of this wallet has been waiting for a block for more than 3 minutes. The allowance can only be changed after it.";

interface AllowanceRequest {
  chainId: number;
  account: Account;
  token: Hex;
  spender: Hex;
  amount: bigint;
  /** When the order that needs the allowance runs out, in Unix seconds. */
  deadline?: number;
}

interface AllowanceState {
  allowance: bigint;
  blockNumber: bigint;
  /** The number of the wallet's next transaction after this block. */
  nonce: number;
}

/** UNI and COMP report 2^96 - 1 for an allowance without a limit. */
const isUnlimited = (allowance: bigint) => allowance >= UNLIMITED || allowance === 2n ** 96n - 1n;

const pause = () => new Promise((resolve) => setTimeout(resolve, 1_000));

/**
 * Repeats a question, because the nodes behind one address don't all know a new block at once. A
 * question is one request, or some at the same time, so none starts after ASKING_MS or after `end`.
 */
async function keepAsking<T>(ask: () => Promise<T>, end = Number.POSITIVE_INFINITY): Promise<T> {
  const lastTry = Math.min(Date.now() + ASKING_MS, end);
  let error: unknown = new Error(WAITED_TOO_LONG);
  while (Date.now() < lastTry) {
    try {
      return await ask();
    } catch (e: unknown) {
      error = e;
      await pause();
    }
  }
  throw error;
}

async function raiseAllowance(request: AllowanceRequest) {
  const { chainId, account, token, spender, amount, deadline } = request;
  const chain = getChainById(chainId);
  if (!chain) throw new Error(`Unsupported chain: ${chainId}`);
  const { address } = account;
  const transport = getTransportForChain(chainId);
  const publicClient = createPublicClient({ chain, transport });
  // keepAsking repeats the questions, so this client must not do that too
  const reader = createPublicClient({
    chain,
    transport: (options) => transport({ ...options, retryCount: 0 }),
  });
  // An approval must not take the place of a revocation that another tool sends in the meantime
  const walletClient = createWalletClientForChain(account, chainId, undefined, {
    isExclusive: true,
  });
  const erc20 = { address: token, abi: erc20Abi } as const;
  const approval = { ...erc20, functionName: "approve", account } as const;

  const readAllowance = (blockNumber: bigint) =>
    reader.readContract({
      ...erc20,
      functionName: "allowance",
      args: [address, spender],
      blockNumber,
    });

  /**
   * The allowance in the newest block, or null while a transaction of the wallet is on its way,
   * because that could change the allowance.
   */
  const readState = async (end: number): Promise<AllowanceState | null> => {
    const blockNumber = await keepAsking(() => reader.getBlockNumber({ cacheTime: 0 }), end);
    const [allowance, nonce] = await keepAsking(
      () =>
        Promise.all([
          readAllowance(blockNumber),
          reader.getTransactionCount({ address, blockNumber }),
        ]),
      end
    );
    // The node that answers can lag behind, and then it doesn't know what web3agent just sent
    if (nonce < countSentTransactions(chainId, address)) return null;
    const state = { allowance, blockNumber, nonce };
    if (isUnlimited(allowance)) return state;
    // The approval gets the next number, so nothing else may be waiting for a block
    const pending = await keepAsking(
      () => reader.getTransactionCount({ address, blockTag: "pending" }),
      end
    );
    return nonce < pending ? null : state;
  };

  /** Looks until nothing is on its way any more. keepAsking ends that when it takes too long. */
  const waitForState = async (): Promise<AllowanceState> => {
    const end = Date.now() + WAITING_MS;
    for (;;) {
      const state = await readState(end);
      if (state && Date.now() < end) return state;
      await pause();
    }
  };

  /** Whether the token itself takes this approval. Throws when the node can't say. */
  const isAccepted = async (value: bigint, blockNumber: bigint) => {
    const data = encodeFunctionData({ ...approval, args: [spender, value] });
    try {
      const answer = await reader.call({ account: address, to: token, data, blockNumber });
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
  const change = async ({ allowance, nonce }: AllowanceState, to: bigint) => {
    // The chain takes each number once, so nothing gets in between without being noticed
    const approve = { ...approval, args: [spender, to], chain, nonce } as const;
    const hash = await walletClient.writeContract(approve);
    process.stderr.write(`[orbs] Approval of ${to} units of ${token} sent: ${hash}\n`);
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    // It can be the receipt of another transaction that got the same number
    if (receipt.status !== "success" || receipt.transactionHash !== hash) {
      throw new Error(`Approval transaction ${hash} failed`);
    }

    // Some tokens refuse without an error, so only the result counts. It can be less than `to` when
    // an open order uses a part of it in the same block.
    const result = await keepAsking(() => readAllowance(receipt.blockNumber));
    if (to === 0n ? result > 0n : result <= allowance) {
      throw new Error(`Approval transaction ${hash} left the allowance at ${result}`);
    }
  };

  const state = await waitForState();
  const { allowance, blockNumber } = state;
  if (isUnlimited(allowance)) return;

  // Some tokens, such as USDT on Ethereum, only change an allowance that is zero
  const total = allowance + amount;
  const canChange = allowance === 0n || (await keepAsking(() => isAccepted(total, blockNumber)));
  const isTooLate = () => deadline !== undefined && hasRunOut(deadline);
  if (isTooLate()) {
    throw new Error("The order ran out before its approval could be sent. Place it again.");
  }
  if (canChange) return await change(state, total);
  try {
    await change(state, 0n);
    const next = await waitForState();
    // It may have revoked the allowance, and this would bring it back
    if (next.nonce !== state.nonce + 1) {
      throw new Error("Another transaction of this wallet came in between");
    }
    // Open swaps and orders need their part back, even when this order ran out or the time to sign
    // is over
    await withSigningTime(() => change(next, isTooLate() ? allowance : total));
  } catch (e: unknown) {
    throw new Error(
      `${token} only changes an allowance from zero, so the one for ${spender} had to be 0 before it could be ${total}. That failed, so it may be 0 now. Swaps and orders that are still open need ${allowance} of it. ${e}`
    );
  }
}

const lastChanges = new Map<number, Promise<void>>();

/**
 * Lets a contract take this much more of a token. Swaps and orders that aren't filled yet use the
 * same allowance, so the amount is added to it.
 *
 * ERC-20 only knows "set the allowance to", so an order that is filled between the reading and the
 * change leaves its amount allowed. Permit2 and Orbs take tokens only with a signature of the
 * wallet, so nobody can use that rest without a new swap or order.
 */
export async function addAllowance(request: AllowanceRequest): Promise<void> {
  const { chainId, amount } = request;
  if (amount === 0n) return;
  // One after another on each chain: two at once would read the same allowance, and one would fail.
  const lastChange = lastChanges.get(chainId) ?? Promise.resolve();
  const change = lastChange.then(() => raiseAllowance(request));
  lastChanges.set(
    chainId,
    change.catch(() => undefined)
  );
  await change;
}
