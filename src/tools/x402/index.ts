import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { PaymentRequired } from "@x402/fetch";
import { getChainById } from "../../chains/registry.js";
import { tokenSpend } from "../../policy/spend.js";
import type { ToolCategory } from "../../runtime/types.js";
import type { ToolDefinition } from "../../tools/register.js";
import {
  formatToolError,
  formatToolErrorFromUnknown,
  formatToolResponse,
} from "../../utils/errors.js";
import { zodToJsonSchema } from "../../utils/json-schema.js";
import { validateInput } from "../../utils/validation.js";
import { executeWrite } from "../../utils/write.js";
import { registerExecutor } from "../../wallet/confirmation.js";
import {
  type X402ApprovedPayment,
  createX402Client,
  probePaymentRequirements,
} from "../../x402/client.js";
import { x402ApprovedPaymentSchema, x402PayableOfferSchema } from "../../x402/schemas.js";
import { createToolHandler } from "../shared/handler-factory.js";
import {
  x402CheckRequirementsSchema,
  x402FetchExecutorSchema,
  x402FetchSchema,
} from "./schemas.js";

function toExecutorParams(params: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined));
}

const x402CheckRequirements = createToolHandler(
  x402CheckRequirementsSchema,
  async (input: { url: string; method?: string; headers?: Record<string, string> }) => {
    const { requirements } = await probePaymentRequirements(input.url, input.method, input.headers);
    if (!requirements) {
      return { paymentRequired: false, message: "No payment required for this URL" };
    }
    return { paymentRequired: true, requirements };
  },
  "X402_ERROR"
);

/** Returns the first offer that x402 can pay from this wallet. */
function findPayableOffer(requirements: PaymentRequired): X402ApprovedPayment | undefined {
  const { x402Version, accepts } = requirements;
  // The client pays version 2 only, and x402 fails on a list with an empty entry
  if (x402Version !== 2 || !Array.isArray(accepts) || !accepts.every(Boolean)) return undefined;
  for (const offer of accepts) {
    const payable = x402PayableOfferSchema.safeParse(offer).data;
    if (payable && getChainById(getPaymentChainId(payable))) {
      return x402ApprovedPaymentSchema.parse(payable);
    }
  }
  return undefined;
}

function getPaymentChainId(payment: X402ApprovedPayment): number {
  return Number(payment.network.split(":")[1]);
}

async function x402Fetch(params: Record<string, unknown>): Promise<CallToolResult> {
  const v = validateInput(x402FetchSchema, params);
  if (!v.success) return v.error;
  const { url, method, headers, body } = v.data;

  try {
    const { requirements, probeResponse } = await probePaymentRequirements(
      url,
      method,
      headers,
      body
    );
    if (!requirements) {
      const responseText = await probeResponse.text();
      return formatToolResponse({
        status: probeResponse.status,
        ok: probeResponse.ok,
        body: responseText,
        paymentMade: false,
      });
    }

    const approvedPayment = findPayableOffer(requirements);
    if (!approvedPayment) {
      return formatToolError(
        "X402_NO_PAYABLE_OFFER",
        `${url} asks for a payment that web3agent can't make. It pays exact token amounts on supported EVM chains with x402 version 2. x402_check_requirements shows the offers.`
      );
    }

    const { network, asset, amount } = approvedPayment;
    const chainId = getPaymentChainId(approvedPayment);
    return await executeWrite({
      toolName: "x402_fetch",
      // An encoded URL can't pass for a part of the sentence
      description: `Pay ${amount} units of ${asset} on ${network} to access ${new URL(url).href}`,
      params: toExecutorParams(x402FetchExecutorSchema.parse({ ...v.data, approvedPayment })),
      executor: executeFetchNow,
      spend: tokenSpend(chainId, asset, amount),
    });
  } catch (e: unknown) {
    return formatToolErrorFromUnknown("X402_FETCH_ERROR", e);
  }
}

async function executeFetchNow(params: Record<string, unknown>): Promise<CallToolResult> {
  const parsed = x402FetchExecutorSchema.safeParse(params);
  if (!parsed.success) {
    return formatToolError(
      "X402_FETCH_ERROR",
      "This request does not record which payment was approved, so nothing was paid. Call x402_fetch again."
    );
  }

  try {
    const { url, method = "GET", body, headers, approvedPayment } = parsed.data;
    const { fetchWithPayment } = createX402Client(
      getPaymentChainId(approvedPayment),
      approvedPayment
    );

    const response = await fetchWithPayment(url, {
      method,
      body: body ?? undefined,
      headers,
    });

    const responseText = await response.text();
    return formatToolResponse({
      status: response.status,
      ok: response.ok,
      body: responseText,
    });
  } catch (e: unknown) {
    return formatToolError("X402_FETCH_ERROR", e instanceof Error ? e.message : String(e));
  }
}

export function getX402ToolDefinitions(): ToolDefinition[] {
  return [
    {
      name: "x402_check_requirements",
      category: "agenticEconomy" as ToolCategory,
      description:
        "Check if a URL requires x402 payment. Returns payment requirements (amount, network, token) or confirms no payment needed. Use before x402_fetch to preview costs.",
      inputSchema: zodToJsonSchema(x402CheckRequirementsSchema) as Record<string, unknown>,
      handler: x402CheckRequirements,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    {
      name: "x402_fetch",
      category: "agenticEconomy" as ToolCategory,
      description:
        "Fetch a URL, automatically paying via x402 protocol if required. Checks payment cost first, queues confirmation if payment needed, then executes. No-op if no payment required.",
      inputSchema: zodToJsonSchema(x402FetchSchema) as Record<string, unknown>,
      handler: x402Fetch,
      riskLevel: "financial",
      annotations: { destructiveHint: true, openWorldHint: true },
    },
  ];
}

export function registerX402Executors(): void {
  registerExecutor("x402_fetch", executeFetchNow);
}
