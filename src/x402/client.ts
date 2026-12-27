import { decodePaymentRequiredHeader } from "@x402/core/http";
import { ExactEvmScheme, toClientEvmSigner } from "@x402/evm";
import type { PaymentPolicy, PaymentRequired } from "@x402/fetch";
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { createPublicClient, createWalletClient, publicActions } from "viem";
import type { LocalAccount } from "viem/accounts";
import type { z } from "zod";
import { getChainById } from "../chains/registry.js";
import { getTransportForChain } from "../config/wallet-factory.js";
import { resilientFetch } from "../utils/resilient-fetch.js";
import { getActiveAccount } from "../wallet/persistence.js";
import { x402ApprovedPaymentSchema } from "./schemas.js";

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
        x402ApprovedPaymentSchema.safeParse(offer).success &&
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

  const transport = getTransportForChain(chainId);
  const publicClient = createPublicClient({ chain, transport });

  const account = getActiveAccount();
  const walletClient = createWalletClient({ account, chain, transport }).extend(publicActions);

  const localAccount = (walletClient.account ?? account) as LocalAccount;
  const signer = toClientEvmSigner(localAccount, publicClient);
  const scheme = new ExactEvmScheme(signer);

  const client = new x402Client().register("eip155:*", scheme);
  if (approved) client.setSpendControls(false).registerPolicy(onlyApproved(approved));
  const fetchWithPayment = wrapFetchWithPayment(globalThis.fetch, client);

  return { client, fetchWithPayment };
}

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

  const headerValue = response.headers.get("PAYMENT-REQUIRED");
  if (headerValue) {
    try {
      return { requirements: decodePaymentRequiredHeader(headerValue), probeResponse: response };
    } catch (err: unknown) {
      process.stderr.write(`[x402] Failed to decode PAYMENT-REQUIRED header: ${err}\n`);
    }
  }

  try {
    const text = await response.clone().text();
    if (text) {
      return { requirements: JSON.parse(text) as PaymentRequired, probeResponse: response };
    }
  } catch (err: unknown) {
    process.stderr.write(`[x402] Failed to parse 402 response body from ${url}: ${err}\n`);
  }

  return { requirements: null, probeResponse: response };
}
