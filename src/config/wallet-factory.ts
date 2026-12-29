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

/** Percent codes stand for bytes, so texts are compared as bytes, with one character for each. */
function toBytes(text: string): string {
  return Buffer.from(text).toString("latin1");
}

function decode(bytes: string): string {
  return bytes.replace(/%[\da-f]{2}/gi, (code) =>
    String.fromCharCode(Number.parseInt(code.slice(1), 16))
  );
}

/**
 * Every piece of these texts that is as long as the shortest key. Longer keys consist of several.
 * Servers repeat an address as it is or decoded, and with a plus or a space. In a decoded address,
 * a percent sign can look like the start of a code.
 */
function getPieces(texts: string[]): Set<string> {
  const pieces = new Set<string>();
  const decoded = texts.map(decode);
  for (const text of [...texts, ...decoded, ...decoded.map(decode)]) {
    const bytes = text.replaceAll("+", " ");
    for (let end = SHORTEST_KEY; end <= bytes.length; end++) {
      pieces.add(bytes.slice(end - SHORTEST_KEY, end));
    }
  }
  return pieces;
}

/**
 * Marks every byte that belongs to one of these pieces, in the text as it is or in the text that its
 * codes stand for. Servers can encode any byte, also in an address that has codes already.
 */
function findPieces(bytes: string, pieces: Set<string>, decodings = 2): Uint8Array {
  const isFound = new Uint8Array(bytes.length);
  const text = bytes.replaceAll("+", " ");
  for (let start = 0; start < text.length; start++) {
    if (!pieces.has(text.slice(start, start + SHORTEST_KEY))) continue;
    isFound.fill(1, start, start + SHORTEST_KEY);
  }

  const decoded = decode(bytes);
  if (decodings === 0 || decoded === bytes) return isFound;
  let start = 0;
  for (const isFoundDecoded of findPieces(decoded, pieces, decodings - 1)) {
    const end = start + (/^%[\da-f]{2}/i.test(bytes.slice(start, start + 3)) ? 3 : 1);
    if (isFoundDecoded) isFound.fill(1, start, end);
    start = end;
  }
  return isFound;
}

/** Replaces these pieces in a text. The rest stays as the server wrote it. */
function hidePieces(text: string, pieces: Set<string>): string {
  const bytes = toBytes(text);
  const isFound = findPieces(bytes, pieces);
  let shown = "";
  let end = 0;
  for (let start = isFound.indexOf(1); start >= 0; start = isFound.indexOf(1, end)) {
    shown += `${bytes.slice(end, start)}***`;
    end = isFound.indexOf(0, start);
    if (end < 0) end = bytes.length;
  }
  return shown ? Buffer.from(shown + bytes.slice(end), "latin1").toString() : text;
}

/**
 * Takes keys out of everything in an error: its texts, its causes, and what the server sent. Errors
 * are changed, because callers check their class. The rest is copied, because the question to the
 * server is part of the error too, and callers still use it.
 */
function hideKeys(
  value: unknown,
  pieces: Set<string>,
  seen = new Map<unknown, unknown>()
): unknown {
  if (typeof value === "string" || typeof value === "number") {
    const text = hidePieces(String(value), pieces);
    return text === String(value) ? value : text;
  }
  if (typeof value !== "object" || value === null) return value;
  if (seen.has(value)) return seen.get(value);

  const isError = value instanceof Error;
  const result = isError ? value : Array.isArray(value) ? [] : {};
  seen.set(value, result);
  // Only viem needed them, and their copy would be empty
  if (isError) Reflect.deleteProperty(value, "headers");
  for (const name of Object.getOwnPropertyNames(value)) {
    const content = hideKeys(Reflect.get(value, name), pieces, seen);
    Reflect.set(result, isError ? name : hidePieces(name, pieces), content);
  }
  return result;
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
  const login = Buffer.from(decode(`${url.username}:${url.password}`), "latin1").toString("base64");
  const pieces = getPieces([login, url.username, url.password, `${url.pathname}${url.search}`]);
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
