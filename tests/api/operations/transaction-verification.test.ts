import { createPublicClient, custom } from "viem";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { assertConfirmedLifiPermit2Transaction } from "../../../src/api/operations/lifi-permit2-receipt.js";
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
const TRANSACTION = {
  blockHash: `0x${"34".repeat(32)}`,
  from: FROM,
  to: TO,
  hash: TX_HASH,
  input: "0x",
  value: "0x0",
};

const result = { status: "confirmed", txHash: TX_HASH, type: "transaction" } as const;

const check = () => getConfirmedReceipt(action, result);
/** Bridges with a Permit2 signature have their own check, because the wallet adds the signature. */
const checkBridge = () =>
  assertConfirmedLifiPermit2Transaction({ send: result }, action, { kind: "permit2" } as never);

/** What the node says about the transaction. null means that it doesn't have it. */
function answer(answers: { receipt: unknown; transaction?: unknown }) {
  node.request.mockImplementation(async ({ method }: { method: string }) => {
    if (method === "eth_getTransactionReceipt") return answers.receipt;
    if (method === "eth_getTransactionByHash") return answers.transaction ?? null;
    throw new Error(`Unexpected request: ${method}`);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getConfirmedReceipt", () => {
  it("returns the receipt of a confirmed transaction", async () => {
    answer({ receipt: RECEIPT, transaction: TRANSACTION });
    await expect(check()).resolves.toMatchObject({ status: "success", transactionHash: TX_HASH });
  });

  it.each([
    ["went somewhere else", { ...RECEIPT, to: FROM }, TRANSACTION, "target does not match"],
    [
      "sent something else",
      RECEIPT,
      { ...TRANSACTION, value: "0x1" },
      "target, calldata, or value",
    ],
  ])("refuses a transaction that %s", async (_case, receipt, transaction, message) => {
    answer({ receipt, transaction });
    await expect(check()).rejects.toMatchObject({
      code: "INVALID_PARAMS",
      message: expect.stringContaining(message),
    });
  });
});

describe.each([
  ["an action", check],
  ["a bridge with a Permit2 signature", checkBridge],
])("the check of %s", (_name, check) => {
  it.each([
    ["has no receipt yet", { receipt: null, transaction: TRANSACTION }],
    ["is not known to every node yet", { receipt: RECEIPT, transaction: null }],
    [
      "is not in a block for every node yet",
      { receipt: RECEIPT, transaction: { ...TRANSACTION, blockHash: null } },
    ],
  ])("says that a transaction is pending when it %s", async (_case, answers) => {
    answer(answers);
    await expect(check()).rejects.toMatchObject({
      code: "TRANSACTION_PENDING",
      message: expect.stringContaining("Don't send it again"),
    });
  });

  it("refuses a transaction that failed", async () => {
    answer({ receipt: { ...RECEIPT, status: "0x0" }, transaction: TRANSACTION });
    await expect(check()).rejects.toMatchObject({
      code: "INVALID_PARAMS",
      message: "Action result send must reference a successful confirmed transaction",
    });
  });

  it("doesn't call a transaction pending when the node can't be reached", async () => {
    node.request.mockRejectedValue(new Error("connection lost"));
    await expect(check()).rejects.toMatchObject({
      code: "INVALID_PARAMS",
      message: "Failed to verify transaction result for action send",
    });
  });
});
