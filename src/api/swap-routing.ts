import { robinhood } from "viem/chains";

export type SameChainSwapProvider = "0x" | "orbs";

export function selectSameChainSwapProvider(chainId: number): SameChainSwapProvider {
  return chainId === robinhood.id ? "0x" : "orbs";
}
