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

/** Takes keys out of an error, its causes, and the answer of the server that they contain. */
function hideKeys(error: unknown, keys: string[]): void {
  if (typeof error !== "object" || error === null) return;
  const fields =
    error instanceof Error
      ? ["message", "stack", "shortMessage", "details", "data", "cause"]
      : Object.keys(error);
  for (const field of fields) {
    const value: unknown = Reflect.get(error, field);
    if (typeof value === "string") {
      const text = keys.reduce((rest, key) => rest.replaceAll(key, "***"), value);
      Reflect.set(error, field, text);
    } else {
      hideKeys(value, keys);
    }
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
  const parts = [url.username, url.password, ...`${url.pathname}${url.search}`.split(/[/?&=]/)];
  const keys = [login, ...parts, ...parts.map(decode)]
    .filter((part) => part.length >= SHORTEST_KEY)
    .sort((a, b) => b.length - a.length);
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
        hideKeys(error, keys);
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
