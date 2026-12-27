import { z } from "zod";

export const x402ApprovedPaymentSchema = z.object({
  network: z
    .string()
    .regex(/^eip155:\d+$/)
    .describe("Network of the approved offer, e.g. eip155:8453"),
  asset: z
    .string()
    .regex(/^0x[\da-f]{40}$/i)
    .describe("Token contract of the approved offer"),
  amount: z.string().regex(/^\d+$/).describe("Approved amount in the token's smallest units"),
});

// --- Output Schemas ---

export const x402ProbeResultSchema = z.object({
  requirements: z.unknown().nullable().describe("Payment requirements (null if no payment needed)"),
});
