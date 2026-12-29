import { MAX_CONTROL_PLANE_RESPONSE_BYTES, readLimitedText, x402HTTPClient } from "@x402/core/http";
import { ExactEvmScheme } from "@x402/evm";
import type { PaymentPolicy, PaymentRequired } from "@x402/fetch";
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import type { LocalAccount } from "viem/accounts";
import type { z } from "zod";
import { getChainById } from "../chains/registry.js";
import { resilientFetch } from "../utils/resilient-fetch.js";
import { parseJsonText } from "../utils/tool-results.js";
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
  if (!getChainById(chainId)) {
    throw new Error(`[x402] Unsupported chain ID: ${chainId}`);
  }

  // Just enough to sign a payment. If x402 could also read the chain or sign transactions, it would
  // sign token approvals for a server that asks for them.
  const { address, signTypedData } = getActiveAccount() as LocalAccount;
  const scheme = new ExactEvmScheme({ address, signTypedData });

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

  try {
    // The reader and the parser that x402 uses when it pays, so both see the same offers
    const text = await readLimitedText(response.clone(), MAX_CONTROL_PLANE_RESPONSE_BYTES);
    const requirements = new x402HTTPClient(new x402Client()).getPaymentRequiredResponse(
      (name) => response.headers.get(name),
      parseJsonText(text)
    );
    return { requirements, probeResponse: response };
  } catch (e: unknown) {
    const reason = e instanceof Error ? e.message : String(e);
    throw new Error(`${url} asks for a payment, but not in a form x402 can read: ${reason}`);
  }
}
