import { z } from "zod";
import {
  chainIdOptionalSchema,
  coinAmount,
  required,
  tokenUnits,
} from "../../api/schemas/common.js";

export const evmGetBalanceSchema = z.object({
  address: z.string(required("address")).describe("Wallet address or ENS name"),
  chainId: chainIdOptionalSchema,
});

export const evmGetTokenBalanceSchema = z.object({
  tokenAddress: z.string(required("tokenAddress")).describe("ERC-20 token contract address"),
  ownerAddress: z.string(required("ownerAddress")).describe("Owner wallet address"),
  chainId: chainIdOptionalSchema,
});

export const evmGetAllowanceSchema = z.object({
  tokenAddress: z.string(required("tokenAddress")).describe("ERC-20 token contract address"),
  ownerAddress: z
    .string()
    .optional()
    .describe("Owner wallet address (defaults to active wallet when available)"),
  spenderAddress: z.string(required("spenderAddress")).describe("Approved spender address"),
  chainId: chainIdOptionalSchema,
});

export const evmGetBlockSchema = z.object({
  blockIdentifier: z
    .string(required("blockIdentifier"))
    .describe("Block number (decimal string) or 0x-prefixed block hash"),
  chainId: chainIdOptionalSchema,
});

export const evmGetLatestBlockSchema = z.object({
  chainId: chainIdOptionalSchema,
});

export const evmGetTransactionSchema = z.object({
  txHash: z.string(required("txHash")).describe("Transaction hash"),
  chainId: chainIdOptionalSchema,
});

export const evmGetTransactionReceiptSchema = evmGetTransactionSchema;

export const evmWaitForTransactionSchema = z.object({
  txHash: z.string(required("txHash")).describe("Transaction hash"),
  confirmations: z.number().optional().describe("Required confirmation count"),
  chainId: chainIdOptionalSchema,
});

export const evmGetGasPriceSchema = z.object({
  chainId: chainIdOptionalSchema,
});

export const evmGetChainInfoSchema = z.object({
  chainId: chainIdOptionalSchema,
});

export const evmResolveEnsSchema = z.object({
  ensName: z.string(required("ensName")).describe("ENS name (for example vitalik.eth)"),
  chainId: chainIdOptionalSchema,
});

export const evmLookupEnsSchema = z.object({
  address: z.string(required("address")).describe("Address to reverse-resolve"),
  chainId: chainIdOptionalSchema,
});

export const evmGetContractAbiSchema = z.object({
  contractAddress: z.string(required("contractAddress")).describe("Contract address"),
  chainId: chainIdOptionalSchema,
});

export const evmRegisterAbiSchema = z.object({
  label: z
    .string(required("label"))
    .describe("Short label to reference this ABI (e.g. 'uniswap-router', 'aave-pool')"),
  abiJson: z.string(required("abiJson")).describe("Full contract ABI as JSON string"),
});

export const evmListRegisteredAbisSchema = z.object({});

export const evmReadContractSchema = z.object({
  contractAddress: z.string(required("contractAddress")).describe("Contract address"),
  functionName: z.string(required("functionName")).describe("Function name to call"),
  args: z.array(z.string()).optional().describe("Function arguments as strings"),
  abiJson: z.string().optional().describe("Optional ABI JSON string"),
  abiLabel: z.string().optional().describe("Label of a registered ABI (from evm_register_abi)"),
  chainId: chainIdOptionalSchema,
});

export const evmWriteContractSchema = z.object({
  contractAddress: z.string(required("contractAddress")).describe("Contract address"),
  functionName: z.string(required("functionName")).describe("State-changing function name"),
  args: z.array(z.string()).optional().describe("Function arguments as strings"),
  value: coinAmount("value").optional().describe("Optional native amount in ether units"),
  abiJson: z.string().optional().describe("Optional ABI JSON string"),
  abiLabel: z.string().optional().describe("Label of a registered ABI (from evm_register_abi)"),
  chainId: chainIdOptionalSchema,
});

export const evmTransferNativeSchema = z.object({
  to: z.string(required("to")).describe("Recipient address or ENS name"),
  amount: coinAmount("amount").describe("Amount in ether units"),
  chainId: chainIdOptionalSchema,
});

export const evmTransferErc20Schema = z.object({
  tokenAddress: z.string(required("tokenAddress")).describe("ERC-20 token address"),
  to: z.string(required("to")).describe("Recipient address or ENS name"),
  amount: tokenUnits("amount").describe("Token amount in smallest units (wei-equivalent)"),
  chainId: chainIdOptionalSchema,
});

export const evmApproveTokenSchema = z.object({
  tokenAddress: z.string(required("tokenAddress")).describe("ERC-20 token address"),
  spenderAddress: z.string(required("spenderAddress")).describe("Spender address or ENS name"),
  amount: tokenUnits("amount").describe("Raw token allowance amount"),
  chainId: chainIdOptionalSchema,
});

export const evmGetNftInfoSchema = z.object({
  tokenAddress: z.string(required("tokenAddress")).describe("ERC-721 contract address"),
  tokenId: z.string(required("tokenId")).describe("Token ID as string"),
  chainId: chainIdOptionalSchema,
});

export const evmGetErc1155BalanceSchema = z.object({
  tokenAddress: z.string(required("tokenAddress")).describe("ERC-1155 contract address"),
  tokenId: z.string(required("tokenId")).describe("Token ID as string"),
  ownerAddress: z.string(required("ownerAddress")).describe("Owner wallet address"),
  chainId: chainIdOptionalSchema,
});

export const evmSignMessageSchema = z.object({
  message: z.string(required("message")).describe("Message to sign"),
});

export const evmSignTypedDataSchema = z.object({
  domainJson: z.string(required("domainJson")).describe("EIP-712 domain JSON string"),
  typesJson: z.string(required("typesJson")).describe("EIP-712 types JSON string"),
  primaryType: z.string(required("primaryType")).describe("Primary type name"),
  messageJson: z.string(required("messageJson")).describe("Typed message JSON string"),
});

const multicallEntry = z.object({
  contractAddress: z.string().describe("Contract address"),
  functionName: z.string().describe("Function name to call"),
  args: z.array(z.string()).optional().describe("Function arguments as strings"),
  abiJson: z.string().optional().describe("Optional ABI JSON string"),
  abiLabel: z.string().optional().describe("Label of a registered ABI"),
});

export const evmMulticallSchema = z.object({
  calls: z.array(multicallEntry, required("calls")).describe("Contract calls to execute"),
  allowFailure: z.boolean().optional().describe("Continue if individual call fails"),
  chainId: chainIdOptionalSchema,
});
