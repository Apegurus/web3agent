/** How long a chain can take to show that coins have left a wallet. */
const SETTLING_MS = 2 * 60_000;

/** What a wallet has left after writes that its balance on the chain may not show yet. */
interface Ledger {
  left: bigint;
  /** Writes that aren't done yet. */
  running: number;
  /** When the last successful write was done. */
  spentAt: number;
}

const ledgers = new Map<string, Ledger>();

function getOpenLedger(wallet: string): Ledger | undefined {
  const ledger = ledgers.get(wallet);
  const isOpen = ledger && (ledger.running > 0 || Date.now() - ledger.spentAt <= SETTLING_MS);
  return isOpen ? ledger : undefined;
}

/** The coins a new write can count on. `wallet` names a wallet on one chain. */
export function getUsableCoins(wallet: string, chainBalance: bigint): bigint {
  const left = getOpenLedger(wallet)?.left ?? chainBalance;
  return left < chainBalance ? left : chainBalance;
}

/** Sets a wallet's own coins aside for a write. Call the result when the write is done. */
export function setCoinsAside(
  wallet: string,
  chainBalance: bigint,
  coins: bigint
): (spent: boolean) => void {
  const left = getUsableCoins(wallet, chainBalance) - coins;
  const ledger = getOpenLedger(wallet) ?? { left, running: 0, spentAt: 0 };
  ledger.left = left;
  ledger.running += 1;
  ledgers.set(wallet, ledger);
  return (spent) => {
    ledger.running -= 1;
    if (spent) ledger.spentAt = Date.now();
    else ledger.left += coins;
  };
}
