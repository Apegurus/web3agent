import { z } from "zod";
import { chainIdOptionalSchema, tokenUnits } from "../../api/schemas/common.js";

export const erc8183CreateJobSchema = z.object({
  provider: z.string().describe("Provider wallet address"),
  evaluator: z.string().describe("Evaluator wallet address"),
  description: z.string().describe("Job description"),
  expiryDuration: z.number().describe("Job expiry in seconds from now"),
  hook: z.string().optional().describe("Hook address (default zero address)"),
  chainId: chainIdOptionalSchema,
});

export const erc8183SetBudgetSchema = z.object({
  jobId: z.number().describe("Job ID"),
  amount: tokenUnits("amount").describe("Budget amount in token smallest units"),
  chainId: chainIdOptionalSchema,
});

export const erc8183FundJobSchema = z.object({
  jobId: z.number().describe("Job ID"),
  expectedBudget: tokenUnits("expectedBudget").describe(
    "Expected budget amount in token smallest units"
  ),
  chainId: chainIdOptionalSchema,
});

export const erc8183SubmitJobSchema = z.object({
  jobId: z.number().describe("Job ID"),
  deliverable: z.string().describe("Deliverable description (will be keccak256 hashed)"),
  chainId: chainIdOptionalSchema,
});

export const erc8183CompleteJobSchema = z.object({
  jobId: z.number().describe("Job ID"),
  reason: z.string().optional().describe("Completion reason"),
  chainId: chainIdOptionalSchema,
});

export const erc8183RejectJobSchema = z.object({
  jobId: z.number().describe("Job ID"),
  reason: z.string().optional().describe("Rejection reason"),
  chainId: chainIdOptionalSchema,
});

export const erc8183ClaimRefundSchema = z.object({
  jobId: z.number().describe("Job ID"),
  chainId: chainIdOptionalSchema,
});

export const erc8183GetJobSchema = z.object({
  jobId: z.number().describe("Job ID"),
  chainId: chainIdOptionalSchema,
});
