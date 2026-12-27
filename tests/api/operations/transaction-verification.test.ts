import { createPublicClient, custom } from "viem";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getConfirmedReceipt } from "../../../src/api/operations/transaction-verification.js";
import type { PreparedTransactionAction } from "../../../src/api/types.js";

const node = vi.hoisted(() => ({ request: vi.fn() }));

// A real viem client, so these tests see the errors that viem really throws
vi.mock("../../../src/operations/chain-access.js", () => ({
  createPublicClientForRuntimeChain: () =>
    createPublicClient({ transport: custom(node, { retryCount: 0 }) }),
}));

const TX_HASH = `0x${"12".repeat(32)}` as const;
const FROM = "0x1111111111111111111111111111111111111111";
const TO = "0x2222222222222222222222222222222222222222";
const action: PreparedTransactionAction = {
  id: "send",
  label: "Send",
  tx: { chainId: 1, from: FROM, to: TO, value: "0", data: "0x" },
  type: "transaction",
};
const RECEIPT = { status: "0x1", from: FROM, to: TO, transactionHash: TX_HASH, logs: [] };
const TRANSACTION = { from: FROM, to: TO, hash: TX_HASH, input: "0x", value: "0x0" };

function check() {
  return getConfirmedReceipt(action, { status: "confirmed", txHash: TX_HASH, type: "transaction" });
}

/** What the node says about the transaction. null means that it doesn't have it. */
function answer(answers: { receipt: unknown; transaction?: unknown }) {
  node.request.mockImplementation(async ({ method }: { method: string }) => {
    if (method === "eth_getTransactionReceipt") return answers.receipt;
    if (method === "eth_getTransactionByHash") return answers.transaction ?? null;
    throw new Error(`Unexpected request: ${method}`);
  });
}

describe("getConfirmedReceipt", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns the receipt of a confirmed transaction", async () => {
    answer({ receipt: RECEIPT, transaction: TRANSACTION });
    await expect(check()).resolves.toMatchObject({ status: "success", transactionHash: TX_HASH });
  });

  it.each([
    ["has no receipt yet", { receipt: null }],
    ["is not known to every node yet", { receipt: RECEIPT, transaction: null }],
  ])("says that a transaction is pending when it %s", async (_case, answers) => {
    answer(answers);
    await expect(check()).rejects.toMatchObject({
      code: "TRANSACTION_PENDING",
      message: expect.stringContaining("Don't send it again"),
    });
  });

  it.each([
    ["failed", { receipt: { ...RECEIPT, status: "0x0" } }, "successful confirmed transaction"],
    [
      "did something else",
      { receipt: RECEIPT, transaction: { ...TRANSACTION, value: "0x1" } },
      "does not match the prepared sender, target, calldata, or value",
    ],
  ])("refuses a transaction that %s", async (_case, answers, message) => {
    answer(answers);
    await expect(check()).rejects.toMatchObject({
      code: "INVALID_PARAMS",
      message: expect.stringContaining(message),
    });
  });

  it("doesn't call a transaction pending when the node can't be reached", async () => {
    node.request.mockRejectedValue(new Error("connection lost"));
    await expect(check()).rejects.toMatchObject({
      message: "Failed to verify transaction result for action send",
    });
  });
});
