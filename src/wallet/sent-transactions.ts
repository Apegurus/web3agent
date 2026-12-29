import { BaseError, type Hex, HttpRequestError, type HttpTransport, parseTransaction } from "viem";

/** How long a node can lag behind. After that, a transaction is in a block or it was dropped. */
const LAG_MS = 3 * 60_000;

export interface SendingOptions {
  /** Whether nothing else that web3agent sends may have the same number. */
  isExclusive?: boolean;
}

interface SentTransaction {
  nonce: number;
  isExclusive: boolean;
  /** When it stops counting. There is no end until the server has answered. */
  end: number;
}

/** What web3agent sent lately, for each wallet and chain. */
const sentTransactions = new Map<string, SentTransaction[]>();

function getSentTransactions(chainId: number, address: string): SentTransaction[] {
  const wallet = `${chainId}:${address.toLowerCase()}`;
  const sent = (sentTransactions.get(wallet) ?? []).filter(({ end }) => Date.now() < end);
  sentTransactions.set(wallet, sent);
  return sent;
}

/**
 * How many transactions of this wallet a node has to know, or else it lags behind what web3agent
 * sent. 0 when that is long ago.
 */
export function countSentTransactions(chainId: number, address: string): number {
  return Math.max(0, ...getSentTransactions(chainId, address).map(({ nonce }) => nonce + 1));
}

function readNonce(transaction: Hex): number | null {
  try {
    return parseTransaction(transaction).nonce ?? 0;
  } catch (e: unknown) {
    process.stderr.write(`[wallet] Could not count a transaction: ${e}\n`);
    return null;
  }
}

/** What nodes say when they don't take a transaction, and gateways when they don't forward it. */
const REFUSALS =
  /nonce too|insufficient funds|account balance|underpriced|less than block base fee|intrinsic gas|execution reverted|rate limit|request limit|too many request|compute units/i;

/**
 * Whether the server clearly refused a transaction. Otherwise it can be on its way although sending
 * failed. For example, a gateway can lose the answer of the node behind it, and some report that in
 * the same form as an error of the node. viem doesn't tell the status of such an answer.
 */
function isRefused(e: unknown): boolean {
  if (!(e instanceof BaseError)) return false;
  if (REFUSALS.test(e.details)) return true;
  // 408 is another way to say that an answer got lost
  const status = e instanceof HttpRequestError ? (e.status ?? 0) : 0;
  return status >= 400 && status < 500 && status !== 408;
}

/** Counts every transaction that this wallet sends on this chain, whichever tool it comes from. */
export function withTransactionCount(
  transport: HttpTransport,
  chainId: number,
  address: string,
  { isExclusive = false }: SendingOptions = {}
): HttpTransport {
  return (options) => {
    const connection = transport(options);

    const send = async (transaction: Hex, forward: () => Promise<unknown>) => {
      const nonce = readNonce(transaction);
      if (nonce === null) return await forward();

      const sent = getSentTransactions(chainId, address);
      // With the same number, one would take the place of the other
      if (sent.some((other) => other.nonce === nonce && (isExclusive || other.isExclusive))) {
        throw new BaseError(
          `Another transaction of this wallet was just sent with the same nonce (${nonce}), so this one was not. Try again in a moment.`
        );
      }
      // It counts from here on, so that nothing gets in between
      const entry = { nonce, isExclusive, end: Number.POSITIVE_INFINITY };
      sent.push(entry);
      try {
        const hash = await forward();
        entry.end = Date.now() + LAG_MS;
        return hash;
      } catch (e: unknown) {
        entry.end = isRefused(e) ? 0 : Date.now() + LAG_MS;
        throw e;
      }
    };

    const request = async (...params: Parameters<typeof connection.request>) => {
      const [{ method, params: content }] = params;
      const forward = () => connection.request(...params);
      if (method !== "eth_sendRawTransaction") return await forward();
      const [transaction] = content as [Hex];
      return await send(transaction, forward);
    };
    return { ...connection, request: request as typeof connection.request };
  };
}
