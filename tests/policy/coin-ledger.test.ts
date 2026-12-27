import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getUsableCoins, setCoinsAside } from "../../src/policy/coin-ledger.js";

const MINUTE = 60_000;
let wallet = "";
let count = 0;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // The ledger lives as long as the server, so each test takes a new wallet
  count += 1;
  wallet = `wallet ${count}`;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the ledger of a wallet's own coins", () => {
  it("goes by the balance on the chain when nothing was spent", () => {
    expect(getUsableCoins(wallet, 100n)).toBe(100n);
  });

  it("keeps spent coins aside until the chain has had time to show it", () => {
    const finish = setCoinsAside(wallet, 100n, 40n);
    expect(getUsableCoins(wallet, 100n)).toBe(60n);
    finish(true);
    vi.advanceTimersByTime(2 * MINUTE);
    expect(getUsableCoins(wallet, 100n)).toBe(60n);
    expect(getUsableCoins("another wallet", 100n)).toBe(100n);

    vi.advanceTimersByTime(1);
    expect(getUsableCoins(wallet, 100n)).toBe(100n);
  });

  it("waits for a write that takes longer, and starts the time when it is done", () => {
    const finish = setCoinsAside(wallet, 100n, 40n);
    vi.advanceTimersByTime(30 * MINUTE);
    expect(getUsableCoins(wallet, 100n)).toBe(60n);

    finish(true);
    vi.advanceTimersByTime(MINUTE);
    expect(getUsableCoins(wallet, 100n)).toBe(60n);
  });

  it("gets back only the coins of the write that failed", () => {
    const finishFirst = setCoinsAside(wallet, 100n, 40n);
    vi.advanceTimersByTime(30 * MINUTE);
    const finishSecond = setCoinsAside(wallet, 100n, 25n);
    expect(getUsableCoins(wallet, 100n)).toBe(35n);
    finishSecond(true);
    finishFirst(false);
    expect(getUsableCoins(wallet, 100n)).toBe(75n);
  });

  it("goes by the chain again when the only write failed", () => {
    setCoinsAside(wallet, 100n, 40n)(false);
    expect(getUsableCoins(wallet, 150n)).toBe(150n);
  });

  it("counts coins once when the chain already shows that they left", () => {
    setCoinsAside(wallet, 100n, 40n)(true);
    expect(getUsableCoins(wallet, 60n)).toBe(60n);
    setCoinsAside(wallet, 60n, 10n)(true);
    expect(getUsableCoins(wallet, 60n)).toBe(50n);
  });

  it("notices coins that left some other way", () => {
    setCoinsAside(wallet, 100n, 40n)(true);
    expect(getUsableCoins(wallet, 5n)).toBe(5n);
  });
});
