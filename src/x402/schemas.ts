import { maxUint256 } from "viem";
import { z } from "zod";

const addressSchema = z.string().regex(/^0x[\da-fA-F]{40}$/);

/** x402 also takes amounts that start with zeros. The approval shows them without. */
const amountSchema = z
  .string()
  .refine((amount) => /^\d{1,78}$/.test(amount) && BigInt(amount) <= maxUint256)
  .transform((amount) => BigInt(amount).toString());

export const x402ApprovedPaymentSchema = z.object({
  network: z
    .string()
    .regex(/^eip155:\d+$/)
    .describe("Network of the approved offer, e.g. eip155:8453"),
  asset: addressSchema.describe("Token contract of the approved offer"),
  amount: amountSchema.describe("Approved amount in the token's smallest units"),
});

/** An offer x402 can sign. It checks most of this itself, but only after the approval. */
export const x402PayableOfferSchema = x402ApprovedPaymentSchema.extend({
  scheme: z.literal("exact").describe("Payment scheme: a fixed amount"),
  payTo: addressSchema.describe("Address that receives the payment"),
  maxTimeoutSeconds: z.number().int().positive().describe("How long the payment stays valid"),
  extra: z
    .object({ paymentFlow: z.enum(["authorization", "upfront", "escrow"]).nullish() })
    .and(
      z.union([
        z.object({ assetTransferMethod: z.literal("permit2") }),
        z.object({
          assetTransferMethod: z.literal("eip3009").nullish(),
          name: z.string().min(1),
          version: z.string().min(1),
        }),
      ])
    )
    .describe("Transfer method. All but Permit2 need the token's name and version to sign"),
});

// --- Output Schemas ---

export const x402ProbeResultSchema = z.object({
  requirements: z.unknown().nullable().describe("Payment requirements (null if no payment needed)"),
});
