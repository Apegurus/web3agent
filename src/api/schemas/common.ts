import { type Hex, isAddress, isHex } from "viem";
import { z } from "zod";

/** Names a missing field; any other problem keeps zod's own message. */
export const required = (field: string) => ({
  error: (issue: { input?: unknown }) =>
    issue.input === undefined ? `${field} is required` : undefined,
});

/** An amount of a token in its smallest unit. */
export const tokenUnits = (field: string) =>
  z
    .string(required(field))
    .regex(
      /^\d+$/,
      "must be a whole number in the token's smallest unit, such as 1000000 for 1 USDC"
    );

/** An amount of a chain's own coin in ether units, which have 18 decimals. */
export const coinAmount = (field: string) =>
  z
    .string(required(field))
    .regex(
      /^(\d+(\.\d{0,18}0*)?|\.\d{1,18}0*)$/,
      "must be a number of coins with at most 18 decimals, such as 0.05 for 0.05 ETH"
    );

export const addressSchema = z
  .string()
  .describe("Valid EVM address (0x-prefixed, checksummed)")
  .refine((value) => isAddress(value), {
    message: "must be a valid EVM address",
  }) as z.ZodType<Hex, Hex>;

export const hexSchema = z
  .string()
  .describe("Hex-encoded data (0x-prefixed)")
  .refine((value) => isHex(value), {
    message: "must be a valid 0x-prefixed hex string",
  }) as z.ZodType<Hex, Hex>;

export const typedDataPayloadSchema = z.object({
  domain: z.record(z.string(), z.unknown()).describe("EIP-712 domain object"),
  types: z
    .record(
      z.string(),
      z.array(
        z.object({
          name: z.string().describe("Field name"),
          type: z.string().describe("Solidity type"),
        })
      )
    )
    .describe("EIP-712 type definitions"),
  primaryType: z.string().describe("Primary type name"),
  message: z.record(z.string(), z.unknown()).describe("Typed data message"),
});

export const preparedTransactionRequestSchema = z.object({
  from: addressSchema
    .optional()
    .describe(
      "Account authorized to submit newly prepared transactions; omitted by legacy v1 state"
    ),
  to: addressSchema.describe("Target contract address"),
  chainId: z.number().int().describe("Chain ID"),
  data: hexSchema.optional().describe("Transaction calldata"),
  dataHash: hexSchema.optional().describe("Keccak-256 hash of the exact transaction calldata"),
  value: z.string().optional().describe("Native value to send"),
  gasLimit: z.string().optional().describe("Gas limit"),
});

export const preparedTransactionActionSchema = z.object({
  id: z.string().describe("Unique action identifier"),
  type: z.literal("transaction").describe("Action type"),
  label: z.string().describe("Human-readable description"),
  tx: preparedTransactionRequestSchema.describe("Transaction to execute"),
});

export const preparedSignTypedDataActionSchema = z.object({
  id: z.string().describe("Unique action identifier"),
  type: z.literal("signTypedData").describe("Action type"),
  label: z.string().describe("Human-readable description"),
  chainId: z.number().int().describe("Chain ID for signing"),
  eip712: typedDataPayloadSchema.describe("EIP-712 typed data payload"),
  typedDataHash: hexSchema
    .optional()
    .describe(
      "EIP-712 hash of the exact domain, types, primary type, and message when the adapter commits the payload"
    ),
});

export const preparedSignMessageActionSchema = z.object({
  id: z.string().describe("Unique action identifier"),
  type: z.literal("signMessage").describe("Action type"),
  label: z.string().describe("Human-readable description"),
  chainId: z.number().int().describe("Chain ID for signing"),
  message: z.string().describe("Message to sign"),
});

export const preparedActionSchema = z.union([
  preparedTransactionActionSchema,
  preparedSignTypedDataActionSchema,
  preparedSignMessageActionSchema,
]);

export const operationActionResultSchema = z.union([
  z.object({
    type: z.literal("transaction").describe("Action type discriminator"),
    txHash: z.string(required("txHash")).describe("Confirmed transaction hash"),
    status: z.literal("confirmed").describe("Transaction confirmation status"),
  }),
  z.object({
    type: z.literal("signature").describe("Action type discriminator"),
    signature: z.string(required("signature")).describe("EIP-712 typed-data signature"),
  }),
  z.object({
    type: z.literal("messageSignature").describe("Action type discriminator"),
    signature: z.string(required("signature")).describe("Personal message signature"),
  }),
]);

export const operationActionResultsMapSchema = z.record(z.string(), operationActionResultSchema);

// --- Shared base schemas ---

export const chainIdOptionalSchema = z
  .number()
  .optional()
  .describe("Chain ID (defaults to runtime config)");

export const chainIdRequiredSchema = z
  .number()
  .int()
  .describe("Chain ID for the target network (required — no default for indexed data)");

export const tokenPairSchema = z.object({
  fromToken: z.string().describe("Source token address"),
  toToken: z.string().describe("Destination token address"),
});

export const tokenAmountSchema = tokenPairSchema.extend({
  fromAmount: tokenUnits("fromAmount").describe("Amount in smallest token units"),
});

export const tokenEstimateSchema = tokenPairSchema.extend({
  fromDecimals: z.number().optional().describe("Source token decimals"),
  toDecimals: z.number().optional().describe("Destination token decimals"),
  fromAmount: z.string().describe("Input amount"),
  fromAmountUSD: z.string().optional().describe("Input value in USD"),
  toAmount: z.string().describe("Output amount"),
  toAmountUSD: z.string().optional().describe("Output value in USD"),
});

export const emptyInputSchema = z.object({});

export const resumeStateBaseSchema = z.object({
  summary: z.string().optional().describe("Operation summary"),
  intent: z.record(z.string(), z.unknown()).optional().describe("Original intent data"),
  meta: z.record(z.string(), z.unknown()).optional().describe("Operation metadata"),
  actionResults: operationActionResultsMapSchema.optional().describe("Completed action results"),
});
