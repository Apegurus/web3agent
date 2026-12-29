/** How long a chain can take to show that coins have left a wallet. */
const SETTLING_MS = 2 * 60_000;

/** The coins of a write that the balance on the chain may not show yet. */
interface Hold {
  coins: bigint;
  /** When the chain shows them at the latest. Nobody knows as long as the write runs. */
  until: number;
}

interface Ledger {
  holds: Hold[];
  /** What the wallet had left after the last write. null when its balance couldn't be read. */
  left: bigint | null;
}

const ledgers = new Map<string, Ledger>();

function openLedger(wallet: string): Ledger {
  const ledger = ledgers.get(wallet) ?? { holds: [], left: null };
  ledger.holds = ledger.holds.filter(({ until }) => until >= Date.now());
  if (ledger.holds.length === 0) ledger.left = null;
  ledgers.set(wallet, ledger);
  return ledger;
}

/** The coins a new write can count on. `wallet` names a wallet on one chain. */
export function getUsableCoins(wallet: string, chainBalance: bigint): bigint {
  const { holds, left } = openLedger(wallet);
  // At worst, the chain shows none of these writes yet. When it shows some of them, `left` is more
  // exact, but that doesn't know about coins that came in since the last write.
  const atLeast = holds.reduce((rest, { coins }) => rest - coins, chainBalance);
  const usable = left === null || left < atLeast ? atLeast : left;
  return usable < chainBalance ? usable : chainBalance;
}

/**
 * Sets a wallet's own coins aside for a write. `chainBalance` is null when it couldn't be read.
 * Call the result when the write is done.
 */
export function setCoinsAside(
  wallet: string,
  chainBalance: bigint | null,
  coins: bigint
): (spent: boolean) => void {
  const ledger = openLedger(wallet);
  const usable = chainBalance === null ? ledger.left : getUsableCoins(wallet, chainBalance);
  const hold: Hold = { coins, until: Number.POSITIVE_INFINITY };
  ledger.left = usable === null ? null : usable - coins;
  ledger.holds.push(hold);
  return (spent) => {
    if (spent) {
      hold.until = Date.now() + SETTLING_MS;
      return;
    }
    ledger.holds = ledger.holds.filter((other) => other !== hold);
    if (ledger.left !== null) ledger.left += coins;
  };
}
