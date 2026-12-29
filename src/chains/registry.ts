import type { Chain } from "viem";
import * as viemChains from "viem/chains";

/**
 * viem defines these chain IDs more than once, for example because a chain got a new name or a test
 * network used the same ID. These are the definitions web3agent uses.
 */
const CHOSEN_DEFINITIONS: readonly Chain[] = [
  viemChains.anvil,
  viemChains.areum,
  viemChains.base,
  viemChains.baseSepolia,
  viemChains.bitlayer,
  viemChains.bitlayerTestnet,
  viemChains.giwaSepolia,
  viemChains.guruNetwork,
  viemChains.hyperEvm,
  viemChains.kaia,
  viemChains.kairos,
  viemChains.lineaGoerli,
  viemChains.loadAlphanet,
  viemChains.localhost,
  viemChains.nomina,
  viemChains.quai,
  viemChains.zksyncLocalNode,
];

const CHAINS_BY_ID = new Map<number, Chain>();
const CHAINS_BY_NAME = new Map<string, Chain>();

for (const value of [...Object.values(viemChains), ...CHOSEN_DEFINITIONS]) {
  if (value && typeof value === "object" && "id" in value && "name" in value) {
    CHAINS_BY_ID.set(value.id, value as Chain);
  }
}

for (const chain of CHAINS_BY_ID.values()) {
  const name = chain.name.toLowerCase();
  const sameName = CHAINS_BY_NAME.get(name);
  // Some test networks have the name of their main network. The name means the main network.
  if (sameName && !sameName.testnet && chain.testnet) continue;
  CHAINS_BY_NAME.set(name, chain);
}

/** Every chain web3agent knows, in the order of their IDs. */
export function listChains(): Chain[] {
  return [...CHAINS_BY_ID.values()].sort((a, b) => a.id - b.id);
}

export function getChainById(id: number): Chain | undefined {
  return CHAINS_BY_ID.get(id);
}

export function getChainName(id: number): string {
  return getChainById(id)?.name ?? `chain ${id}`;
}

export function getRequiredChain(chainId: number): Chain {
  const chain = getChainById(chainId);
  if (!chain) throw new Error(`Unsupported chain ID: ${chainId}`);
  return chain;
}

export function getChainByName(name: string): Chain | undefined {
  return CHAINS_BY_NAME.get(name.toLowerCase());
}

export function isSupported(id: number): boolean {
  return CHAINS_BY_ID.has(id);
}
