import { formatUnits, isAddress } from "viem";
import { getChainById, getChainName } from "../chains/registry.js";
import { getPublicClientCached, getTokenMetadata } from "../evm/services.js";
import { getAssetPriceUsd, getTokenPriceUsd, isNativeToken } from "../tokens/pricing.js";
import { lookupTokenByAddress } from "../tokens/registry.js";
import { withTimeout } from "../utils/timeout.js";

const PRICING_TIMEOUT_MS = 15_000;

/** Nobody owns this many units of a token, so an approval this large means "no limit". */
const UNLIMITED = 2n ** 159n;

/** What a write takes out of the wallet or an exchange account. Every write has to say. */
export type Spend =
  /** Network fees at most. */
  | { kind: "none" }
  /** It can move funds, but nobody can say how much. */
  | { kind: "unknown" }
  /** Tokens in their smallest units. The zero address stands for the chain's own coin. */
  | { kind: "tokens"; chainId: number; amounts: { token: string; amount: string }[] }
  /** Part of an exchange balance. */
  | { kind: "asset"; asset: string; amount: number };

export const NO_SPEND: Spend = { kind: "none" };
export const UNKNOWN_SPEND: Spend = { kind: "unknown" };

export function tokenSpend(chainId: number, token: string, amount: string): Spend {
  return { kind: "tokens", chainId, amounts: [{ token, amount }] };
}

export interface SpendQuote {
  /** Dollar value. null when it is unknown, 0 when nothing but network fees leaves. */
  usd: number | null;
  /** The part paid in a chain's own coin. The reserve protects that balance. */
  native?: { chainId: number; usd: number };
  /** For the person who approves, e.g. "5 USDC on Base, about $5.00". Empty when usd is 0. */
  text: string;
}

function describeUsd(usd: number | null): string {
  if (usd === null) return "value unknown";
  if (usd < 0.01) return "less than $0.01";
  return usd < 1e12 ? `about $${usd.toFixed(2)}` : "more than $1 trillion";
}

async function getTokenInfo(
  chainId: number,
  token: string
): Promise<{ symbol: string; decimals: number } | null> {
  if (isNativeToken(token)) return getChainById(chainId)?.nativeCurrency ?? null;
  const known = lookupTokenByAddress(token, chainId);
  if (known) return known;
  if (!isAddress(token)) return null;

  const { symbol, decimals } = await getTokenMetadata(getPublicClientCached(chainId), token);
  // The contract picks its own symbol, so keep it short and show the address next to it.
  return { symbol: `${symbol.replace(/[^\w.$-]/g, "").slice(0, 12)} (${token})`, decimals };
}

async function quoteToken(chainId: number, token: string, amount: string) {
  const info = await getTokenInfo(chainId, token);
  if (!info || !/^\d+$/.test(amount)) return { usd: null, text: "an unknown token or amount" };

  const units = BigInt(amount);
  const quantity = formatUnits(units, info.decimals);
  const text = `${units >= UNLIMITED ? "unlimited" : quantity} ${info.symbol}`;
  if (units === 0n) return { usd: 0, text };
  const price = await getTokenPriceUsd(token, chainId);
  return { usd: price ? Number(quantity) * price : null, text };
}

async function quoteTokens(spend: Extract<Spend, { kind: "tokens" }>): Promise<SpendQuote> {
  const { chainId } = spend;
  const parts = await Promise.all(
    spend.amounts.map(async ({ token, amount }) => ({
      ...(await quoteToken(chainId, token, amount)),
      native: isNativeToken(token),
    }))
  );
  const total = (list: typeof parts) => list.reduce((sum, part) => sum + (part.usd ?? 0), 0);

  const usd = parts.some((part) => part.usd === null) ? null : total(parts);
  if (usd === 0) return { usd, text: "" };
  const nativeUsd = total(parts.filter((part) => part.native));
  const amounts = parts.map((part) => part.text).join(" and ");
  return {
    usd,
    ...(nativeUsd > 0 ? { native: { chainId, usd: nativeUsd } } : {}),
    text: `${amounts} on ${getChainName(chainId)}, ${describeUsd(usd)}`,
  };
}

async function quoteAsset(asset: string, amount: number): Promise<SpendQuote> {
  const price = Number.isFinite(amount) && amount > 0 ? await getAssetPriceUsd(asset) : null;
  const usd = price ? amount * price : null;
  // Fifteen digits leave out rounding noise like 0.30000000000000004
  return { usd, text: `${Number(amount.toPrecision(15))} ${asset}, ${describeUsd(usd)}` };
}

/** Prices a spend. Anything that can't be priced is unknown, never free. */
export async function quoteSpend(spend: Spend): Promise<SpendQuote> {
  const unknown = { usd: null, text: describeUsd(null) };
  if (spend.kind === "none") return { usd: 0, text: "" };
  if (spend.kind === "unknown") return unknown;
  try {
    const quote =
      spend.kind === "tokens" ? quoteTokens(spend) : quoteAsset(spend.asset, spend.amount);
    return await withTimeout(quote, PRICING_TIMEOUT_MS, "Pricing");
  } catch (e: unknown) {
    process.stderr.write(`[policy] Could not price a write: ${e}\n`);
    return unknown;
  }
}
