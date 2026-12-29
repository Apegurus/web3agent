import { encodeFunctionData, numberToHex, parseAbi } from "viem";
import { beforeEach, describe, expect, it, vi } from "vitest";

const clientMocks = vi.hoisted(() => ({
  createPublicClient: vi.fn(),
}));

vi.mock("viem", async (importOriginal) => {
  const actual = await importOriginal<typeof import("viem")>();
  return {
    ...actual,
    createPublicClient: (...args: unknown[]) => clientMocks.createPublicClient(...args),
  };
});

const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const SENDER = "0x1234567890123456789012345678901234567890";

function padTopic(address: string): `0x${string}` {
  return `0x${address.toLowerCase().slice(2).padStart(64, "0")}`;
}

describe("simulateTransaction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
  });

  it("uses debug_traceCall when available and resolves balance changes", async () => {
    clientMocks.createPublicClient.mockReturnValue({
      estimateGas: vi.fn().mockResolvedValue(145000n),
      request: vi.fn().mockResolvedValue({
        from: "0x1234567890123456789012345678901234567890",
        to: "0x4200000000000000000000000000000000000006",
        value: "0xde0b6b3a7640000",
        logs: [
          {
            address: BASE_USDC,
            topics: [
              TRANSFER_TOPIC,
              padTopic("0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
              padTopic("0x1234567890123456789012345678901234567890"),
            ],
            data: numberToHex(3200000000n, { size: 32 }),
          },
        ],
      }),
      call: vi.fn(),
    });

    const { simulateTransaction } = await import("../../src/api/simulation.js");
    const result = await simulateTransaction({
      chainId: 8453,
      from: "0x1234567890123456789012345678901234567890",
      to: "0x4200000000000000000000000000000000000006",
      data: "0xdeadbeef",
      value: "1000000000000000000",
    });

    expect(result.success).toBe(true);
    expect(result.gasEstimate).toBe("145000");
    expect(result.balanceChanges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          token: "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE",
          symbol: "ETH",
          direction: "out",
          amount: "1000000000000000000",
        }),
        expect.objectContaining({
          token: BASE_USDC,
          symbol: "USDC",
          decimals: 6,
          direction: "in",
          amount: "3200000000",
        }),
      ])
    );
  });

  it("counts the coins that the transaction sends when the trace leaves them out", async () => {
    clientMocks.createPublicClient.mockReturnValue({
      estimateGas: vi.fn().mockResolvedValue(52000n),
      request: vi.fn().mockResolvedValue({
        calls: [{ type: "CALL", from: BASE_USDC, to: SENDER, value: "0x2" }],
      }),
    });

    const { simulateTransaction } = await import("../../src/api/simulation.js");
    const tx = { chainId: 8453, from: SENDER, to: BASE_USDC, data: "0x", value: "5" } as const;
    await expect(simulateTransaction(tx)).resolves.toMatchObject({
      balanceChanges: [
        { symbol: "ETH", amount: "5", direction: "out" },
        { symbol: "ETH", amount: "2", direction: "in" },
      ],
      balanceChangesSource: "trace",
    });
  });

  it("falls back to static decoding and caches missing debug_traceCall support", async () => {
    const request = vi
      .fn()
      .mockRejectedValueOnce(new Error("Method not found"))
      .mockRejectedValue(new Error("should not be called twice"));
    const call = vi.fn().mockResolvedValue({ data: "0x" });

    clientMocks.createPublicClient.mockReturnValue({
      estimateGas: vi.fn().mockResolvedValue(52000n),
      request,
      call,
    });

    const transferData = encodeFunctionData({
      abi: parseAbi(["function transfer(address to, uint256 amount)"]),
      functionName: "transfer",
      args: ["0x9999999999999999999999999999999999999999", 123n],
    });

    const { simulateTransaction } = await import("../../src/api/simulation.js");

    const first = await simulateTransaction({
      chainId: 8453,
      from: "0x1234567890123456789012345678901234567890",
      to: BASE_USDC,
      data: transferData,
    });
    const second = await simulateTransaction({
      chainId: 8453,
      from: "0x1234567890123456789012345678901234567890",
      to: BASE_USDC,
      data: transferData,
    });

    expect(request).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledTimes(2);
    expect(first.balanceChanges).toEqual([
      {
        token: BASE_USDC,
        symbol: "USDC",
        decimals: 6,
        amount: "123",
        direction: "out",
      },
    ]);
    expect(second.balanceChanges).toEqual(first.balanceChanges);
  });

  it("falls back to static decoding when debug_traceCall returns an unusable payload", async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce({ output: "0x" })
      .mockRejectedValue(new Error("should not retry unusable trace payloads"));
    const call = vi.fn().mockResolvedValue({ data: "0x" });

    clientMocks.createPublicClient.mockReturnValue({
      estimateGas: vi.fn().mockResolvedValue(52000n),
      request,
      call,
    });

    const transferData = encodeFunctionData({
      abi: parseAbi(["function transfer(address to, uint256 amount)"]),
      functionName: "transfer",
      args: ["0x9999999999999999999999999999999999999999", 456n],
    });

    const { clearTraceSupportCache, simulateTransaction } = await import(
      "../../src/api/simulation.js"
    );
    clearTraceSupportCache();

    const result = await simulateTransaction({
      chainId: 8453,
      from: "0x1234567890123456789012345678901234567890",
      to: BASE_USDC,
      data: transferData,
    });
    const second = await simulateTransaction({
      chainId: 8453,
      from: "0x1234567890123456789012345678901234567890",
      to: BASE_USDC,
      data: transferData,
    });

    expect(request).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledTimes(2);
    expect(result.balanceChanges).toEqual([
      {
        token: BASE_USDC,
        symbol: "USDC",
        decimals: 6,
        amount: "456",
        direction: "out",
      },
    ]);
    expect(second.balanceChanges).toEqual(result.balanceChanges);
  });

  it("returns null token metadata when the token is unknown", async () => {
    clientMocks.createPublicClient.mockReturnValue({
      estimateGas: vi.fn().mockResolvedValue(30000n),
      request: vi.fn().mockRejectedValue(new Error("Method not found")),
      call: vi.fn().mockResolvedValue({ data: "0x" }),
    });

    const transferData = encodeFunctionData({
      abi: parseAbi(["function transfer(address to, uint256 amount)"]),
      functionName: "transfer",
      args: ["0x9999999999999999999999999999999999999999", 42n],
    });

    const { simulateTransaction } = await import("../../src/api/simulation.js");
    const result = await simulateTransaction({
      chainId: 8453,
      from: "0x1234567890123456789012345678901234567890",
      to: "0x1111111111111111111111111111111111111111",
      data: transferData,
    });

    expect(result.balanceChanges).toEqual([
      {
        token: "0x1111111111111111111111111111111111111111",
        symbol: null,
        decimals: null,
        amount: "42",
        direction: "out",
      },
    ]);
  });

  it("asks why when the trace of a transaction failed", async () => {
    const request = vi.fn().mockResolvedValue({
      type: "CALL",
      from: "0x1234567890123456789012345678901234567890",
      to: BASE_USDC,
      value: "0x5",
      error: "execution reverted",
    });
    const call = vi.fn().mockRejectedValue(new Error("execution reverted: paused"));
    clientMocks.createPublicClient.mockReturnValue({
      estimateGas: vi.fn().mockResolvedValue(52000n),
      request,
      call,
    });

    const { simulateTransaction } = await import("../../src/api/simulation.js");
    const simulation = () =>
      simulateTransaction({
        chainId: 8453,
        from: "0x1234567890123456789012345678901234567890",
        to: BASE_USDC,
        data: "0xdeadbeef",
        value: "5",
      });
    await expect(simulation()).rejects.toMatchObject({
      code: "SIMULATION_REVERT",
      message: "execution reverted: paused",
    });

    // The node can trace, so the next simulation asks for a trace again
    await expect(simulation()).rejects.toMatchObject({ code: "SIMULATION_REVERT" });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it.each<[string, () => Promise<unknown>]>([
    [
      "refuses to trace, like Base's public server",
      async () => {
        throw new Error("Status: 401, rejected due to request filter settings");
      },
    ],
    [
      "sends a trace that can't be read",
      async () => ({
        type: "CALL",
        from: SENDER,
        to: BASE_USDC,
        value: "0x5",
        logs: [{ address: "0x12", topics: [TRANSFER_TOPIC, "0x", "0x"], data: "0x1" }],
      }),
    ],
  ])("still simulates when the node %s", async (_case, request) => {
    const call = vi.fn().mockResolvedValue({ data: "0x" });
    clientMocks.createPublicClient.mockReturnValue({
      estimateGas: vi.fn().mockResolvedValue(21000n),
      request,
      call,
    });

    const { simulateTransaction } = await import("../../src/api/simulation.js");
    const tx = { chainId: 8453, from: SENDER, to: BASE_USDC, data: "0x", value: "5" } as const;
    await expect(simulateTransaction(tx)).resolves.toMatchObject({
      success: true,
      balanceChanges: [{ symbol: "ETH", amount: "5", direction: "out" }],
      balanceChangesSource: "fallback",
    });
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("throws SIMULATION_REVERT when estimateGas reverts", async () => {
    clientMocks.createPublicClient.mockReturnValue({
      estimateGas: vi.fn().mockRejectedValue(new Error("execution reverted: bad swap")),
      request: vi.fn(),
      call: vi.fn(),
    });

    const { simulateTransaction } = await import("../../src/api/simulation.js");

    await expect(
      simulateTransaction({
        chainId: 8453,
        from: "0x1234567890123456789012345678901234567890",
        to: BASE_USDC,
        data: "0xdeadbeef",
      })
    ).rejects.toMatchObject({
      name: "Web3AgentError",
      code: "SIMULATION_REVERT",
      message: "execution reverted: bad swap",
    });
  });

  it("throws INVALID_PARAMS when value is not a valid integer string", async () => {
    clientMocks.createPublicClient.mockReturnValue({
      estimateGas: vi.fn(),
      request: vi.fn(),
      call: vi.fn(),
    });

    const { simulateTransaction } = await import("../../src/api/simulation.js");

    await expect(
      simulateTransaction({
        chainId: 8453,
        from: "0x1234567890123456789012345678901234567890",
        to: BASE_USDC,
        data: "0xdeadbeef",
        value: "abc",
      })
    ).rejects.toMatchObject({
      name: "Web3AgentError",
      code: "INVALID_PARAMS",
      message: "value must be a valid integer string",
    });
  });
});

import { isUsableTrace, parseNumericValue } from "../../src/api/simulation.js";

describe("parseNumericValue", () => {
  it("returns 0n for undefined", () => {
    expect(parseNumericValue(undefined)).toBe(0n);
  });

  it("returns 0n for bare 0x", () => {
    expect(parseNumericValue("0x")).toBe(0n);
  });

  it("returns 0n for string zero", () => {
    expect(parseNumericValue("0")).toBe(0n);
  });

  it("parses valid hex", () => {
    expect(parseNumericValue("0x1a")).toBe(26n);
  });

  it("parses decimal string", () => {
    expect(parseNumericValue("100")).toBe(100n);
  });

  it("returns 0n for malformed hex", () => {
    expect(parseNumericValue("0xGG")).toBe(0n);
  });
});

describe("isUsableTrace", () => {
  it("returns false for empty trace", () => {
    expect(isUsableTrace({})).toBe(false);
  });

  it("returns false for trace with only from/to", () => {
    expect(isUsableTrace({ from: "0x1", to: "0x2" })).toBe(false);
  });

  it("returns true for trace with logs", () => {
    expect(isUsableTrace({ logs: [{ address: "0x1" }] })).toBe(true);
  });

  it("returns false for trace with empty logs", () => {
    expect(isUsableTrace({ logs: [] })).toBe(false);
  });

  it("returns true for trace with calls", () => {
    expect(isUsableTrace({ calls: [{}] })).toBe(true);
  });

  it("returns true for trace with value", () => {
    expect(isUsableTrace({ value: "0x1" })).toBe(true);
  });

  it("returns false for trace with zero value", () => {
    expect(isUsableTrace({ value: "0x0" })).toBe(false);
  });
});
