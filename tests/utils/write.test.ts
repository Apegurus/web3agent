import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  checkLimits: vi.fn(),
  runWithinLimits: vi.fn(),
  enqueue: vi.fn(),
  queue: { enabled: true },
}));

vi.mock("../../src/wallet/persistence.js", () => ({ getWalletState: vi.fn() }));
vi.mock("../../src/wallet/confirmation.js", () => ({
  confirmationQueue: Object.assign(mocks.queue, { enqueue: mocks.enqueue }),
}));
vi.mock("../../src/policy/gate.js", () => ({
  checkLimits: mocks.checkLimits,
  runWithinLimits: mocks.runWithinLimits,
}));

import { NO_SPEND, type Spend, UNKNOWN_SPEND } from "../../src/policy/spend.js";
import {
  type ExecuteWriteOptions,
  executeWrite,
  showInApproval,
  withApprovalSetting,
} from "../../src/utils/write.js";
import { getWalletState } from "../../src/wallet/persistence.js";

const WALLET = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const FIVE_USDC: Spend = { kind: "asset", asset: "USDC", amount: 5 };
const refusal: CallToolResult = { content: [{ type: "text", text: "refused" }], isError: true };
const done: CallToolResult = { content: [{ type: "text", text: "done" }], isError: false };

const executor = vi.fn(async () => done);

function write(options: Partial<ExecuteWriteOptions> = {}) {
  return executeWrite({
    toolName: "send_tx",
    description: "Send it",
    params: { to: "0xabc" },
    executor,
    spend: FIVE_USDC,
    ...options,
  });
}

function useWallet(mode: "private-key" | "read-only") {
  vi.mocked(getWalletState).mockReturnValue({
    mode,
    ...(mode === "read-only" ? {} : { address: WALLET }),
    chainId: 1,
    accountIndex: 0,
    addressIndex: 0,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.queue.enabled = true;
  mocks.checkLimits.mockResolvedValue(null);
  mocks.runWithinLimits.mockImplementation((_write, run: () => Promise<CallToolResult>) => run());
  mocks.enqueue.mockReturnValue({ queued: true, id: "op-1", summary: "Queued" });
  useWallet("private-key");
});

describe("executeWrite", () => {
  it("needs a wallet that can sign", async () => {
    useWallet("read-only");
    const result = await write();
    expect(result.structuredContent).toMatchObject({ error: { code: "WALLET_READ_ONLY" } });
    expect(mocks.enqueue).not.toHaveBeenCalled();
    expect(executor).not.toHaveBeenCalled();
  });

  it("needs no wallet for a write on an exchange account", async () => {
    useWallet("read-only");
    expect((await write({ usesWallet: false })).isError).toBe(false);
    const [, , , , walletAddress] = mocks.enqueue.mock.calls[0];
    expect(walletAddress).toBeUndefined();
  });

  it("queues the write with its value and doesn't run it", async () => {
    const result = await write();
    expect(result.structuredContent).toEqual({
      ok: true,
      data: { status: "pending_confirmation", id: "op-1", summary: "Queued", estimatedUsd: 5 },
    });
    expect(mocks.enqueue).toHaveBeenCalledWith(
      "send_tx",
      "Send it (5 USDC, about $5.00)",
      { to: "0xabc" },
      executor,
      WALLET,
      FIVE_USDC,
      { usd: 5, knownUsd: 5, priced: ["USDC"], text: "5 USDC, about $5.00" }
    );
    expect(executor).not.toHaveBeenCalled();
  });

  it.each([
    { spend: UNKNOWN_SPEND, description: "Send it (value unknown)", estimatedUsd: null },
    { spend: NO_SPEND, description: "Send it", estimatedUsd: 0 },
  ])("asks for approval of '$description'", async ({ spend, description, estimatedUsd }) => {
    const result = await write({ spend });
    expect(mocks.enqueue.mock.calls[0][1]).toBe(description);
    expect(result.structuredContent).toMatchObject({ data: { estimatedUsd } });
  });

  // Contracts would read some of these as an amount, while nobody could price them
  it.each(["0x5", " 5", "1.5", "-5", "1e3", ""])("refuses the token amount %j", async (amount) => {
    const amounts = [
      { token: WALLET, amount: "5" },
      { token: WALLET, amount },
    ];
    const spend: Spend = { kind: "tokens", chainId: 1, amounts };
    expect((await write({ spend })).structuredContent).toMatchObject({
      error: { code: "INVALID_PARAMS" },
    });
    mocks.queue.enabled = false;
    expect((await write({ spend })).isError).toBe(true);
    expect(mocks.enqueue).not.toHaveBeenCalled();
    expect(executor).not.toHaveBeenCalled();
  });

  it.each([
    { before: true, after: false },
    { before: false, after: true },
  ])(
    "does nothing when approvals go from $before to $after meanwhile",
    async ({ before, after }) => {
      const queued: string[] = [];
      mocks.enqueue.mockImplementation((name: string) => {
        if (mocks.queue.enabled) queued.push(name);
        return { queued: mocks.queue.enabled, id: null, summary: "" };
      });
      const expectNothing = async (result: Promise<CallToolResult>) => {
        mocks.queue.enabled = after;
        expect((await result).structuredContent).toMatchObject({
          error: { code: "APPROVALS_CHANGED" },
        });
        expect(queued).toEqual([]);
        expect(executor).not.toHaveBeenCalled();
      };

      mocks.queue.enabled = before;
      await expectNothing(write()); // It still looks up the price

      mocks.queue.enabled = before;
      const prepareAndWrite = async () => {
        await Promise.resolve(); // Many tools get a quote or a plan first
        return write();
      };
      await expectNothing(withApprovalSetting(prepareAndWrite));
    }
  );

  it("doesn't queue a write above the limits", async () => {
    mocks.checkLimits.mockResolvedValue(refusal);
    expect(await write()).toBe(refusal);
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("runs the write within the limits when approvals are off", async () => {
    mocks.queue.enabled = false;
    expect(await write()).toBe(done);
    expect(mocks.runWithinLimits).toHaveBeenCalledWith(
      expect.objectContaining({ toolName: "send_tx", walletAddress: WALLET, approval: false }),
      expect.any(Function)
    );
    expect(executor).toHaveBeenCalledWith({ to: "0xabc" });
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("doesn't run a write above the limits when approvals are off", async () => {
    mocks.queue.enabled = false;
    mocks.runWithinLimits.mockResolvedValue(refusal);
    expect(await write()).toBe(refusal);
    expect(executor).not.toHaveBeenCalled();
  });
});

describe("showInApproval", () => {
  it("shows short content in full, on one line", () => {
    expect(showInApproval({ note: "a\nb", amounts: ["1", 2] })).toBe(
      '{"note":"a\\nb","amounts":["1",2]}'
    );
  });

  it("says when there is nothing", () => {
    expect(showInApproval(undefined)).toBe("nothing");
  });

  it("says when it leaves something out", () => {
    expect(showInApproval("x".repeat(600))).toBe(
      `"${"x".repeat(499)}… (cut, 602 characters in total)`
    );
  });
});
