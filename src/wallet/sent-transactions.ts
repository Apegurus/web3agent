import { type Hex, type HttpTransport, parseTransaction } from "viem";

/** How long a node can lag behind. After that, a transaction is in a block or it was dropped. */
const LAG_MS = 3 * 60_000;

/** How many transactions a wallet has on a chain, counting the last one that web3agent sent. */
const sentCounts = new Map<string, { count: number; sentAt: number }>();

function getWalletName(chainId: number, address: string): string {
  return `${chainId}:${address.toLowerCase()}`;
}

/**
 * How many transactions of this wallet a node has to know, or else it lags behind what web3agent
 * sent. 0 when that is long ago.
 */
export function countSentTransactions(chainId: number, address: string): number {
  const last = sentCounts.get(getWalletName(chainId, address));
  return last && Date.now() - last.sentAt < LAG_MS ? last.count : 0;
}

function countTransaction(chainId: number, address: string, transaction: Hex): void {
  try {
    const { nonce = 0 } = parseTransaction(transaction);
    // Two at the same time can get here in any order
    const count = Math.max(nonce + 1, countSentTransactions(chainId, address));
    sentCounts.set(getWalletName(chainId, address), { count, sentAt: Date.now() });
  } catch (e: unknown) {
    // It is on its way already, so this must not look like a failure
    process.stderr.write(`[wallet] Could not count a transaction: ${e}\n`);
  }
}

/** Counts every transaction that this wallet sends on this chain, whichever tool it comes from. */
export function withTransactionCount(
  transport: HttpTransport,
  chainId: number,
  address: string
): HttpTransport {
  return (options) => {
    const connection = transport(options);
    const request = async (...params: Parameters<typeof connection.request>) => {
      const result = await connection.request(...params);
      const [{ method, params: content }] = params;
      if (method === "eth_sendRawTransaction") {
        const [transaction] = content as [Hex];
        countTransaction(chainId, address, transaction);
      }
      return result;
    };
    return { ...connection, request: request as typeof connection.request };
  };
}
