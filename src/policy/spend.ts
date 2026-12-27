import { formatUnits, isAddress } from "viem";
import { getChainById, getChainName } from "../chains/registry.js";
import { getPublicClientCached, getTokenMetadata } from "../evm/services.js";
import { getAssetPriceUsd, getTokenPriceUsd, isNativeToken } from "../tokens/pricing.js";
import { lookupTokenByAddress } from "../tokens/registry.js";
import { withTimeout } from "../utils/timeout.js";

const PRICING_TIMEOUT_MS = 15_000;

/** Nobody owns this many units of a token, so an approval this large means "no limit". */
export const UNLIMITED = 2n ** 159n;

/** What a write takes out of the wallet or an exchange account. Every write has to say. */
export type Spend =
  /** Network fees at most. */
  | { kind: "none" }
  /** It can move funds, but nobody can say how much. */
  | { kind: "unknown" }
  /**
   * Tokens in their smallest units. The zero address stands for the chain's own coin. `partial`
   * means it can move other funds as well, but nobody can say how much.
   */
  | {
      kind: "tokens";
      chainId: number;
      amounts: { token: string; amount: string }[];
      partial?: boolean;
    }
  /** Part of an exchange balance. `uncapped` means the amount is only what it takes right now. */
  | { kind: "asset"; asset: string; amount: number; uncapped?: boolean };

export const NO_SPEND: Spend = { kind: "none" };
export const UNKNOWN_SPEND: Spend = { kind: "unknown" };

export function tokenSpend(chainId: number, token: string, amount: string): Spend {
  return { kind: "tokens", chainId, amounts: [{ token, amount }] };
}

export interface SpendQuote {
  /** Dollar value. null when nobody can say, 0 when nothing but network fees leaves. */
  usd: number | null;
  /** The part of the value that is known. The limits count it even when `usd` is null. */
  knownUsd: number;
  /** The tokens or the asset whose value is known. */
  priced: string[];
  /**
   * The part paid in a chain's own coin: its amount in the smallest unit, and what is known of its
   * value. The reserve protects that balance.
   */
  native?: { chainId: number; amount: string; usd: number };
  /** For the person who approves, e.g. "5 USDC on Base, about $5.00". Empty when nothing leaves. */
  text: string;
}

function describeUsd(usd: number): string {
  if (usd < 0.01) return "less than $0.01";
  return usd < 1e12 ? `about $${usd.toFixed(2)}` : "more than $1 trillion";
}

/** What to say about a value, of which a part may be unknown. */
function describeValue(knownUsd: number, partlyUnknown: boolean): string {
  if (knownUsd === 0) return partlyUnknown ? "value unknown" : "";
  return `${describeUsd(knownUsd)}${partlyUnknown ? " plus an unknown value" : ""}`;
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
  const units = BigInt(amount);
  // Without the token's decimals, its smallest units are all there is to show.
  let text = `${amount} units of ${token}`;
  const getUsd = async (): Promise<number | null> => {
    const info = await getTokenInfo(chainId, token);
    if (!info) return null;
    const quantity = formatUnits(units, info.decimals);
    text = `${units >= UNLIMITED ? "unlimited" : quantity} ${info.symbol}`;
    const price = units > 0n ? await getTokenPriceUsd(token, chainId) : null;
    return price ? Number(quantity) * price : null;
  };

  try {
    const usd = await withTimeout(getUsd(), PRICING_TIMEOUT_MS, "Pricing");
    return { usd: units > 0n ? usd : 0, text };
  } catch (e: unknown) {
    process.stderr.write(`[policy] Could not price ${token}: ${e}\n`);
    return { usd: units > 0n ? null : 0, text };
  }
}

async function quoteTokens(spend: Extract<Spend, { kind: "tokens" }>): Promise<SpendQuote> {
  const { chainId } = spend;
  const parts = await Promise.all(
    spend.amounts.map(async ({ token, amount }) => ({
      ...(await quoteToken(chainId, token, amount)),
      token,
      amount: BigInt(amount),
    }))
  );
  const total = (list: typeof parts) => list.reduce((sum, part) => sum + (part.usd ?? 0), 0);

  const knownUsd = total(parts);
  const coins = parts.filter((part) => isNativeToken(part.token));
  const coinAmount = coins.reduce((sum, part) => sum + part.amount, 0n);
  const priced = parts.filter((part) => part.usd !== null).map((part) => part.token);
  const partlyUnknown = spend.partial === true || priced.length < parts.length;
  const amounts = parts.map((part) => part.text).join(" and ");
  const value = describeValue(knownUsd, partlyUnknown);
  return {
    usd: partlyUnknown ? null : knownUsd,
    knownUsd,
    priced,
    ...(coinAmount > 0n
      ? { native: { chainId, amount: coinAmount.toString(), usd: total(coins) } }
      : {}),
    text: `${amounts} on ${getChainName(chainId)}${value && `, ${value}`}`,
  };
}

async function quoteAsset(spend: Extract<Spend, { kind: "asset" }>): Promise<SpendQuote> {
  const { asset, amount, uncapped } = spend;
  const price = await withTimeout(getAssetPriceUsd(asset), PRICING_TIMEOUT_MS, "Pricing");
  const knownUsd = price ? amount * price : 0;
  // Fifteen digits leave out rounding noise like 0.30000000000000004
  const quantity = `${Number(amount.toPrecision(15))} ${asset}`;
  const value = describeValue(knownUsd, price === null);
  const known = { knownUsd, priced: price === null ? [] : [asset] };
  if (!uncapped) return { ...known, usd: price && knownUsd, text: `${quantity}, ${value}` };
  return {
    ...known,
    usd: null,
    text: `${quantity} at the current price, ${value}, but it can take more`,
  };
}

/** Prices a spend. Anything that can't be priced is unknown, never free. */
export async function quoteSpend(spend: Spend): Promise<SpendQuote> {
  if (spend.kind === "none") return { usd: 0, knownUsd: 0, priced: [], text: "" };
  try {
    if (spend.kind === "tokens") return await quoteTokens(spend);
    if (spend.kind === "asset") return await quoteAsset(spend);
  } catch (e: unknown) {
    process.stderr.write(`[policy] Could not price a write: ${e}\n`);
  }
  return { usd: null, knownUsd: 0, priced: [], text: "value unknown" };
}
