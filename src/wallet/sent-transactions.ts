import {
  BaseError,
  type Hex,
  HttpRequestError,
  type HttpTransport,
  TimeoutError,
  parseTransaction,
} from "viem";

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

/** Without a clear no from the server, a transaction can be on its way although sending failed. */
function isRefusal(e: unknown): boolean {
  if (e instanceof HttpRequestError) return e.status !== undefined && e.status < 500;
  return !(e instanceof TimeoutError);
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
        entry.end = isRefusal(e) ? 0 : Date.now() + LAG_MS;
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
