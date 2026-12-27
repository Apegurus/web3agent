import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { atomicWriteJson } from "../utils/atomic-write.js";
import type { SpendRecord, SpendWindow } from "./types.js";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function getSpendLogPath(): string {
  return join(homedir(), ".web3agent", "spend-log.json");
}

let records: SpendRecord[] = [];
let persistChain: Promise<void> = Promise.resolve();
let persistScheduled = false;
let persistNeeded = false;

let nextReservationId = 0;
const pendingReservations = new Map<number, SpendRecord>();

export function reserveSpend(
  toolName: string,
  estimatedUsd: number,
  walletAddress?: string
): number {
  if (!Number.isFinite(estimatedUsd) || estimatedUsd < 0) {
    process.stderr.write(
      `[policy] Refusing reservation for invalid spend (${estimatedUsd}) on ${toolName}: must be a finite non-negative number.\n`
    );
    return nextReservationId++;
  }
  const id = nextReservationId++;
  pendingReservations.set(id, {
    timestamp: new Date().toISOString(),
    toolName,
    estimatedUsd,
    walletAddress,
  });
  return id;
}

/** The log is saved in the background, so a crash right after this loses the newest record. */
export function commitReservation(id: number): void {
  const record = pendingReservations.get(id);
  if (!record) return;
  pendingReservations.delete(id);
  records.push(record);
  pruneOldRecords();
  schedulePersist();
}

export function releaseReservation(id: number): void {
  pendingReservations.delete(id);
}

/** How long a chain can take to show that coins have left a wallet. */
const SETTLING_MS = 2 * 60_000;

/** What wallets have left after writes that their balance on the chain may not show yet. */
const settlingBalances = new Map<string, { usd: number; since: number }>();

/** The balance a new write can count on. `wallet` names a wallet on one chain. */
export function getUsableBalance(wallet: string, chainBalanceUsd: number): number {
  const settling = settlingBalances.get(wallet);
  if (!settling || Date.now() - settling.since > SETTLING_MS) return chainBalanceUsd;
  return Math.min(chainBalanceUsd, settling.usd);
}

/** Sets a wallet's own coins aside for a write. Call the result when the write is done. */
export function reserveCoins(
  wallet: string,
  balanceUsd: number,
  coinsUsd: number
): (spent: boolean) => void {
  settlingBalances.set(wallet, { usd: balanceUsd - coinsUsd, since: Date.now() });
  return (spent) => {
    const settling = settlingBalances.get(wallet);
    if (!settling) return;
    settling.since = Date.now();
    if (!spent) settling.usd += coinsUsd;
  };
}

function schedulePersist(): void {
  persistNeeded = true;
  if (persistScheduled) return;
  persistScheduled = true;
  persistChain = persistChain
    .then(() => {
      persistNeeded = false;
      return persistSpendLog();
    })
    .then(() => {
      persistScheduled = false;
      if (persistNeeded) schedulePersist();
    })
    .catch((e: unknown) => {
      persistScheduled = false;
      process.stderr.write(`[policy] Failed to persist spend log: ${e}\n`);
    });
}

export function getSpendWindow(): SpendWindow {
  pruneOldRecords();
  const now = Date.now();
  let hourlyUsd = 0;
  let dailyUsd = 0;
  let hourlyCount = 0;
  let dailyCount = 0;

  for (const record of records) {
    if (!Number.isFinite(record.estimatedUsd)) continue;
    const age = now - new Date(record.timestamp).getTime();
    if (age <= DAY_MS) {
      dailyUsd += record.estimatedUsd;
      dailyCount++;
    }
    if (age <= HOUR_MS) {
      hourlyUsd += record.estimatedUsd;
      hourlyCount++;
    }
  }

  for (const record of pendingReservations.values()) {
    if (!Number.isFinite(record.estimatedUsd)) continue;
    hourlyUsd += record.estimatedUsd;
    dailyUsd += record.estimatedUsd;
    hourlyCount++;
    dailyCount++;
  }

  return { hourlyUsd, dailyUsd, hourlyCount, dailyCount };
}

export function getRecentRecords(limit = 20): SpendRecord[] {
  pruneOldRecords();
  return records.slice(-limit).reverse();
}

function pruneOldRecords(): void {
  const cutoff = Date.now() - DAY_MS;
  records = records.filter((r) => new Date(r.timestamp).getTime() > cutoff);
}

async function persistSpendLog(): Promise<void> {
  await atomicWriteJson(getSpendLogPath(), records);
}

export async function loadSpendLog(): Promise<number> {
  const filePath = getSpendLogPath();
  if (!existsSync(filePath)) return 0;

  try {
    const raw = await readFile(filePath, "utf-8");
    const parsed = JSON.parse(raw) as SpendRecord[];
    records = parsed;
    pruneOldRecords();
    return records.length;
  } catch (e: unknown) {
    process.stderr.write(`[policy] Failed to load spend log (starting fresh): ${e}\n`);
    records = [];
    return 0;
  }
}

export function resetSpendRecords(): void {
  records = [];
  settlingBalances.clear();
}
