import { Web3AgentError } from "./errors.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function invalidProvenance(message: string): never {
  throw new Web3AgentError({
    code: "ZEROEX_ADAPTER_PROVENANCE_MISMATCH",
    message,
  });
}

export function requireZeroExAdapterProvenance(value: unknown): "native" {
  if (!isRecord(value)) invalidProvenance("0x adapter returned no provenance record");
  if (value.adapterSource !== "native") {
    invalidProvenance("0x adapter returned a missing or invalid adapter source");
  }
  return value.adapterSource;
}

export function requireZeroExExecutionProvenance(value: unknown): void {
  if (!isRecord(value)) invalidProvenance("0x execution returned no provenance record");
  if (value.provider === "lifi") {
    if (
      value.adapterSource === "lifi" &&
      (value.fallbackReason === "no-route" || value.fallbackReason === "provider-unavailable")
    ) {
      return;
    }
    invalidProvenance("LI.FI fallback execution returned incomplete provenance");
  }
  if (value.provider !== "0x") invalidProvenance("0x execution returned an invalid provider");
  requireZeroExAdapterProvenance(value);
}
