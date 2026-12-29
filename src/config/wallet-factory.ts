import type { Account, HttpTransport, WalletClient } from "viem";
import { http, createWalletClient } from "viem";
import { getChainById } from "../chains/registry.js";
import type { RuntimeConfig } from "../types/config.js";
import { type SendingOptions, withTransactionCount } from "../wallet/sent-transactions.js";
import { getConfig } from "./env.js";

const RELIABLE_FALLBACK_RPCS: Record<number, string> = {
  56: "https://bsc-dataseed.bnbchain.org",
};

/** Shorter parts of an address, such as v2 or mainnet, are no keys, and errors need these words. */
const SHORTEST_KEY = 8;

function decode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** Every piece of these texts that is as long as the shortest key. Longer keys consist of several. */
function getPieces(texts: string[]): Set<string> {
  const pieces = new Set<string>();
  for (const text of texts) {
    for (let end = SHORTEST_KEY; end <= text.length; end++) {
      pieces.add(text.slice(end - SHORTEST_KEY, end));
    }
  }
  return pieces;
}

function hidePieces(text: string, pieces: Set<string>): string {
  let result = "";
  let hiddenUntil = 0;
  for (let start = 0; start < text.length; start++) {
    if (!pieces.has(text.slice(start, start + SHORTEST_KEY))) continue;
    if (start >= hiddenUntil) result += `${text.slice(hiddenUntil, start)}***`;
    hiddenUntil = start + SHORTEST_KEY;
  }
  return result + text.slice(hiddenUntil);
}

/** Takes keys out of an error, its causes, and the answer of the server that they contain. */
function hideKeys(error: unknown, pieces: Set<string>, seen = new Set<unknown>()): void {
  if (typeof error !== "object" || error === null || seen.has(error)) return;
  seen.add(error);
  let fields = Object.keys(error);
  if (error instanceof Error) {
    fields = ["message", "stack", "shortMessage", "details", "data", "cause"];
    // They can repeat the address too, and only viem needed them
    Reflect.deleteProperty(error, "headers");
  }
  for (const field of fields) {
    const value: unknown = Reflect.get(error, field);
    if (typeof value === "string") Reflect.set(error, field, hidePieces(value, pieces));
    else hideKeys(value, pieces, seen);
  }
}

/**
 * Connects to a server that the user chose. Its address often contains a key, and agents read the
 * errors. viem repeats the address there, so it only gets to know the name of the server. The server
 * can repeat it too, for example when it doesn't know the path.
 */
function connectTo(address: string): HttpTransport {
  const isWeb = /^\s*https?:\/\//i.test(address) && URL.canParse(address);
  if (!isWeb) {
    throw new Error("RPC_URL and RPC_URL_<chain ID> have to start with http:// or https://");
  }

  const url = new URL(address);
  const login = Buffer.from(`${decode(url.username)}:${decode(url.password)}`).toString("base64");
  const path = `${url.pathname}${url.search}`;
  const texts = [login, url.username, url.password, path, path.replaceAll("+", " ")];
  // The server can repeat the address as it is, or decoded
  const pieces = getPieces([
    ...texts,
    ...texts.map((text) => text.replace(/(%[\da-f]{2})+/gi, decode)),
  ]);
  const hasLogin = Boolean(url.username || url.password);
  url.username = "";
  url.password = "";

  const transport = http(url.origin, {
    fetchFn: (_server, init) => fetch(url, init),
    ...(hasLogin && { fetchOptions: { headers: { Authorization: `Basic ${login}` } } }),
  });
  return (options) => {
    const connection = transport(options);
    const request = async (...question: Parameters<typeof connection.request>) => {
      try {
        return await connection.request(...question);
      } catch (error: unknown) {
        hideKeys(error, pieces);
        throw error;
      }
    };
    return { ...connection, request: request as typeof connection.request };
  };
}

export function getTransportForChain(chainId: number, config?: RuntimeConfig): HttpTransport {
  const resolvedConfig = config ?? getConfig();
  const perChainUrl = resolvedConfig.chainRpcUrls[chainId];
  if (perChainUrl) return connectTo(perChainUrl);
  if (resolvedConfig.rpcUrl && chainId === resolvedConfig.chainId) {
    return connectTo(resolvedConfig.rpcUrl);
  }
  const fallback = RELIABLE_FALLBACK_RPCS[chainId];
  if (fallback) return http(fallback);
  return http();
}

export function createWalletClientForChain(
  account: Account,
  chainId: number,
  config?: RuntimeConfig,
  options?: SendingOptions
): WalletClient {
  const chain = getChainById(chainId);
  if (!chain) {
    throw new Error(`Unsupported chain ID: ${chainId}`);
  }
  const transport = getTransportForChain(chainId, config);
  return createWalletClient({
    account,
    chain,
    transport: withTransactionCount(transport, chainId, account.address, options),
  });
}
