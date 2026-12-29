import { describe, expect, it } from "vitest";
import {
  type TraceCallNode,
  collectTraceChanges,
} from "../../../src/api/simulation/trace-support.js";

const WALLET = "0x1111111111111111111111111111111111111111";
const IMPLEMENTATION = "0x2222222222222222222222222222222222222222";
const OTHER = "0x3333333333333333333333333333333333333333";
const TOKEN = "0x4444444444444444444444444444444444444444";
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

/** What moves in and out of the wallet, by the last characters of the token. */
function collect(trace: TraceCallNode): Record<string, bigint> {
  const changes = new Map<string, bigint>();
  collectTraceChanges(trace, WALLET, changes);
  return Object.fromEntries([...changes].map(([key, amount]) => [key.slice(38), amount]));
}

function transfer(from: string, to: string, amount: bigint) {
  const topic = (address: string) => `0x${address.slice(2).padStart(64, "0")}`;
  return {
    address: TOKEN,
    topics: [TRANSFER_TOPIC, topic(from), topic(to)],
    data: `0x${amount.toString(16).padStart(64, "0")}`,
  };
}

describe("collectTraceChanges", () => {
  it("counts coins that a contract wallet receives through its proxy once", () => {
    const run = { type: "DELEGATECALL", from: WALLET, to: IMPLEMENTATION, value: "0x5" };
    expect(collect({ type: "CALL", from: OTHER, to: WALLET, value: "0x5", calls: [run] })).toEqual({
      "eeee:in": 5n,
    });
  });

  it.each(["DELEGATECALL", "CALLCODE", "STATICCALL"])("counts no coins of a %s", (type) => {
    expect(collect({ type, from: WALLET, to: OTHER, value: "0x5" })).toEqual({});
  });

  it.each(["CALL", "CREATE", "CREATE2", "SELFDESTRUCT", undefined])(
    "counts the coins of a %s",
    (type) => {
      expect(collect({ type, from: WALLET, to: OTHER, value: "0x5" })).toEqual({ "eeee:out": 5n });
      expect(collect({ type, from: OTHER, to: WALLET, value: "0x5" })).toEqual({ "eeee:in": 5n });
    }
  );

  it("still counts tokens that move while a proxy runs its implementation", () => {
    const run = {
      type: "DELEGATECALL",
      from: WALLET,
      to: IMPLEMENTATION,
      value: "0x5",
      logs: [transfer(WALLET, OTHER, 7n)],
    };
    expect(collect({ type: "CALL", from: OTHER, to: WALLET, calls: [run] })).toEqual({
      "4444:out": 7n,
    });
  });

  it("leaves out a failed call and everything in it", () => {
    const failed = {
      type: "CALL",
      from: WALLET,
      to: OTHER,
      value: "0x7",
      error: "execution reverted",
      logs: [transfer(WALLET, OTHER, 7n)],
      calls: [{ type: "CALL", from: OTHER, to: WALLET, value: "0x9" }],
    };
    const worked = { type: "CALL", from: WALLET, to: OTHER, value: "0x2" };
    expect(collect({ type: "CALL", from: OTHER, to: WALLET, calls: [failed, worked] })).toEqual({
      "eeee:out": 2n,
    });
  });
});
