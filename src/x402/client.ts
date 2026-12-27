import { x402HTTPClient } from "@x402/core/http";
import { ExactEvmScheme, toClientEvmSigner } from "@x402/evm";
import type { PaymentPolicy, PaymentRequired } from "@x402/fetch";
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { createPublicClient } from "viem";
import type { LocalAccount } from "viem/accounts";
import type { z } from "zod";
import { getChainById } from "../chains/registry.js";
import { getTransportForChain } from "../config/wallet-factory.js";
import { resilientFetch } from "../utils/resilient-fetch.js";
import { getActiveAccount } from "../wallet/persistence.js";
import { type x402ApprovedPaymentSchema, x402PayableOfferSchema } from "./schemas.js";

export type X402ClientResult = {
  client: x402Client;
  fetchWithPayment: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
};

export type X402ApprovedPayment = z.infer<typeof x402ApprovedPaymentSchema>;

/**
 * Paying means asking the server again, and it may answer differently. Only the
 * approved token and network count, and never more than the approved amount.
 */
function onlyApproved(approved: X402ApprovedPayment): PaymentPolicy {
  return (_version, offers) => {
    const matching = offers.filter(
      (offer) =>
        x402PayableOfferSchema.safeParse(offer).success &&
        offer.network === approved.network &&
        offer.asset.toLowerCase() === approved.asset.toLowerCase() &&
        BigInt(offer.amount) <= BigInt(approved.amount)
    );
    if (matching.length === 0) {
      throw new Error("The server no longer offers the payment you approved. Nothing was paid.");
    }
    return matching;
  };
}

/** Without an approved offer x402's own limit applies: $1, in stablecoins it knows. */
export function createX402Client(
  chainId: number,
  approved?: X402ApprovedPayment
): X402ClientResult {
  const chain = getChainById(chainId);
  if (!chain) {
    throw new Error(`[x402] Unsupported chain ID: ${chainId}`);
  }

  const publicClient = createPublicClient({ chain, transport: getTransportForChain(chainId) });

  // Given signTransaction as well, x402 may also sign an unlimited token approval.
  const { address, signTypedData } = getActiveAccount() as LocalAccount;
  const signer = toClientEvmSigner({ address, signTypedData }, publicClient);
  const scheme = new ExactEvmScheme(signer);

  const client = new x402Client().register("eip155:*", scheme);
  if (approved) client.setSpendControls(false).registerPolicy(onlyApproved(approved));
  const fetchWithPayment = wrapFetchWithPayment(globalThis.fetch, client);

  return { client, fetchWithPayment };
}

/** Requirements are null when no payment is needed. Throws when x402 can't read them. */
export async function probePaymentRequirements(
  url: string,
  method = "GET",
  headers: Record<string, string> = {},
  body?: string
): Promise<{ requirements: PaymentRequired | null; probeResponse: Response }> {
  const response = await resilientFetch(
    url,
    {
      method,
      headers,
      body: body ?? undefined,
    },
    { label: "x402" }
  );

  if (response.status !== 402) {
    return { requirements: null, probeResponse: response };
  }

  // The body matters only in version 1. Without a readable one, the parser below throws.
  const responseBody: unknown = await response
    .clone()
    .json()
    .catch(() => undefined);
  try {
    // The parser that x402 uses when it pays, so both read the same offers
    const requirements = new x402HTTPClient(new x402Client()).getPaymentRequiredResponse(
      (name) => response.headers.get(name),
      responseBody
    );
    return { requirements, probeResponse: response };
  } catch (e: unknown) {
    const reason = e instanceof Error ? e.message : String(e);
    throw new Error(`${url} asks for a payment, but not in a form x402 can read: ${reason}`);
  }
}
