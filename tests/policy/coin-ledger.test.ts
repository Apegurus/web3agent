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

  it("lets the coins of each write go on their own", () => {
    setCoinsAside(wallet, 100n, 40n)(true);
    vi.advanceTimersByTime(1.5 * MINUTE);
    // 40 came in meanwhile, so the chain shows as much as before
    setCoinsAside(wallet, 100n, 5n)(true);
    expect(getUsableCoins(wallet, 95n)).toBe(55n);

    // The chain shows the first write by now. The 5 of the second may still be missing.
    vi.advanceTimersByTime(MINUTE);
    expect(getUsableCoins(wallet, 95n)).toBe(90n);
    vi.advanceTimersByTime(MINUTE + 1);
    expect(getUsableCoins(wallet, 95n)).toBe(95n);
  });

  it("sets coins aside when nobody knows the balance", () => {
    const finish = setCoinsAside(wallet, null, 40n);
    expect(getUsableCoins(wallet, 100n)).toBe(60n);
    setCoinsAside(wallet, null, 25n);
    setCoinsAside(wallet, 100n, 5n);
    expect(getUsableCoins(wallet, 100n)).toBe(30n);
    finish(false);
    expect(getUsableCoins(wallet, 100n)).toBe(70n);
  });

  it("knows what the last write left when nobody knows the balance", () => {
    setCoinsAside(wallet, 100n, 40n)(true);
    setCoinsAside(wallet, null, 5n)(true);
    expect(getUsableCoins(wallet, 60n)).toBe(55n);

    // That was long ago, and coins may have left some other way since
    vi.advanceTimersByTime(3 * MINUTE);
    setCoinsAside(wallet, null, 5n)(true);
    expect(getUsableCoins(wallet, 50n)).toBe(45n);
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

  it.each([
    ["knows exactly what is left", false],
    ["never says too much when coins come in and nobody knows the balance at times", true],
  ])("%s, in whatever order things happen", (_case, isMessy) => {
    let seed = 1;
    const random = (limit: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % limit;
    };

    for (let round = 0; round < 100; round += 1) {
      const name = `${wallet} ${round}`;
      let income = 10_000;
      let writes: {
        coins: number;
        succeeds: boolean;
        finish: (spent: boolean) => void;
        doneAt?: number;
        shownAt: number;
      }[] = [];
      const sum = (list: typeof writes) => list.reduce((total, { coins }) => total + coins, 0);
      const getShown = () =>
        BigInt(income - sum(writes.filter(({ shownAt }) => shownAt <= Date.now())));

      for (let step = 0; step < 40; step += 1) {
        vi.advanceTimersByTime(random(MINUTE));
        if (isMessy && random(4) === 0) income += random(500);

        const running = writes.filter(({ doneAt }) => doneAt === undefined);
        if (running.length === 0 || random(2) === 0) {
          const coins = random(200);
          const balance = isMessy && random(4) === 0 ? null : getShown();
          const finish = setCoinsAside(name, balance, BigInt(coins));
          const succeeds = random(3) > 0;
          // The chain can show a write before web3agent hears that it is done
          const isEarly = succeeds && random(2) === 0;
          const shownAt = isEarly ? Date.now() + random(MINUTE) : Number.POSITIVE_INFINITY;
          writes.push({ coins, succeeds, finish, shownAt });
        } else {
          const write = running[random(running.length)];
          write.finish(write.succeeds);
          write.doneAt = Date.now();
          write.shownAt = Math.min(write.shownAt, write.doneAt + random(2 * MINUTE));
          if (!write.succeeds) writes = writes.filter((other) => other !== write);
        }

        const usable = getUsableCoins(name, getShown());
        const left = BigInt(income - sum(writes));
        if (!isMessy) expect(usable).toBe(left);
        expect(usable <= left).toBe(true);
        // It leaves out the coins of the last two minutes at most
        const latest = writes.filter(
          ({ doneAt = Date.now() }) => doneAt + 2 * MINUTE >= Date.now()
        );
        expect(usable >= getShown() - BigInt(sum(latest))).toBe(true);
      }
    }
  });
});
