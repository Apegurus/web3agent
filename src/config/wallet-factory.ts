import type { Account, HttpTransport, WalletClient } from "viem";
import { http, createWalletClient } from "viem";
import { getChainById } from "../chains/registry.js";
import type { RuntimeConfig } from "../types/config.js";
import { type SendingOptions, withTransactionCount } from "../wallet/sent-transactions.js";
import { getConfig } from "./env.js";

const RELIABLE_FALLBACK_RPCS: Record<number, string> = {
  56: "https://bsc-dataseed.bnbchain.org",
};

/**
 * Connects to a server that the user chose. Its address often contains a key, and viem repeats the
 * address in its errors, which agents read. So viem only gets to know the name of the server.
 */
function connectTo(address: string): HttpTransport {
  const url = URL.canParse(address) ? new URL(address) : undefined;
  if (!url?.protocol.startsWith("http")) {
    throw new Error("RPC_URL and RPC_URL_<chain ID> have to start with http:// or https://");
  }

  const login = `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`;
  const authorization = `Basic ${Buffer.from(login).toString("base64")}`;
  url.username = "";
  url.password = "";
  return http(url.origin, {
    fetchFn: (_server, init) => fetch(url, init),
    ...(login === ":" ? {} : { fetchOptions: { headers: { Authorization: authorization } } }),
  });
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
