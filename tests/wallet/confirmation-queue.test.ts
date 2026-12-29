import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VERSION } from "../../src/version.js";
import { ConfirmationQueueManager, registerExecutor } from "../../src/wallet/confirmation.js";

vi.mock("../../src/wallet/audit.js", () => ({
  appendAuditLog: vi.fn().mockResolvedValue(undefined),
}));

const noopExecutor = async () => ({ content: [{ type: "text" as const, text: "ok" }] });

describe("confirmation queue", () => {
  let queue: ConfirmationQueueManager;
  let tempHome: string;

  beforeEach(async () => {
    tempHome = await mkdtemp(join(tmpdir(), "web3agent-confirmation-"));
    // Pre-create .web3agent so async persists triggered by enqueue() in
    // non-stub-aware tests land successfully rather than silently failing
    // in the schedulePersist catch arm.
    await mkdir(join(tempHome, ".web3agent"), { recursive: true });
    vi.stubEnv("HOME", tempHome);
    queue = new ConfirmationQueueManager(true);
  });

  afterEach(async () => {
    await queue.flushPendingPersists();
    await rm(tempHome, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  it("enqueues operations and returns ID", () => {
    const result = queue.enqueue("swap", "Swap 1 ETH for USDC", { amount: "1" }, noopExecutor);
    expect(result.queued).toBe(true);
    expect(result.id).toBeTruthy();
    expect(result.summary).toContain("swap");
  });

  it("confirms operation and returns params", () => {
    const { id } = queue.enqueue("swap", "Swap 1 ETH", { amount: "1" }, noopExecutor);
    const confirmed = queue.confirm(id as string);
    expect(confirmed).not.toBeNull();
    expect(confirmed?.operation.params.amount).toBe("1");
    expect(confirmed?.stale).toBe(false);
  });

  it("deny removes operation without executing", () => {
    const { id } = queue.enqueue("swap", "Swap", { amount: "1" }, noopExecutor);
    expect(queue.deny(id as string)).toBe(true);
    expect(queue.confirm(id as string)).toBeNull();
  });

  it("disabled queue bypasses enqueue", () => {
    const disabledQueue = new ConfirmationQueueManager(false);
    const result = disabledQueue.enqueue("swap", "Swap", { amount: "1" }, noopExecutor);
    expect(result.queued).toBe(false);
    expect(result.id).toBeNull();
    expect(result.summary).toContain("bypassed");
  });

  it("stale operations warn but still execute", () => {
    const { id } = queue.enqueue("swap", "Swap", { amount: "1" }, noopExecutor);
    const op = queue.list()[0];
    (op as { createdAt: Date }).createdAt = new Date(Date.now() - 31 * 60 * 1000);
    const confirmed = queue.confirm(id as string);
    expect(confirmed?.stale).toBe(true);
    expect(confirmed?.operation.params.amount).toBe("1");
  });

  it("list returns all pending operations", () => {
    queue.enqueue("swap", "Swap A", {}, noopExecutor);
    queue.enqueue("bridge", "Bridge B", {}, noopExecutor);
    expect(queue.list()).toHaveLength(2);
  });

  it("pruneExpired removes stale operations", () => {
    queue.enqueue("swap", "Swap", {}, noopExecutor);
    const ops = queue.list();
    (ops[0] as { createdAt: Date }).createdAt = new Date(Date.now() - 31 * 60 * 1000);
    queue.pruneExpired();
    expect(queue.list()).toHaveLength(0);
  });

  it("confirm returns null for unknown ID", () => {
    expect(queue.confirm("nonexistent")).toBeNull();
  });

  it("persists actual execution provenance in the confirmed audit entry", async () => {
    // Given: a confirmed 0x operation whose execution used LI.FI fallback
    const { appendAuditLog: appendAuditLogMock } = await import("../../src/wallet/audit.js");
    const mocked = vi.mocked(appendAuditLogMock);
    mocked.mockClear();
    const { id } = queue.enqueue("zeroex_swap", "0x swap", {}, noopExecutor);

    // When: confirmation completes with the executor's actual metadata
    queue.complete(id as string, {
      adapterSource: "lifi",
      fallbackReason: "no-route",
      provider: "lifi",
    });

    // Then: history storage receives the actual provider rather than the queued tool source
    expect(mocked).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "CONFIRMED",
        metadata: {
          adapterSource: "lifi",
          fallbackReason: "no-route",
          provider: "lifi",
        },
      })
    );
  });

  it("quarantines a durably claimed operation after restart instead of replaying it", async () => {
    // Given: a financial operation whose execution claim reached disk before submission
    const { appendAuditLog: appendAuditLogMock } = await import("../../src/wallet/audit.js");
    const mocked = vi.mocked(appendAuditLogMock);
    mocked.mockClear();
    registerExecutor("claimed-swap", noopExecutor);
    const { id } = queue.enqueue("claimed-swap", "Claimed swap", { amount: "1" }, noopExecutor);

    // When: execution is claimed and a new process restores the queue
    const claim = await queue.claimForExecution(id as string);
    const persisted = JSON.parse(
      await readFile(join(tempHome, ".web3agent", "pending-ops.json"), "utf-8")
    ) as Array<{ executionState?: string }>;
    const restoredQueue = new ConfirmationQueueManager(true);
    const restored = await restoredQueue.loadQueue();

    // Then: the claim is durable and cannot become a second executable operation
    expect(claim?.operation.id).toBe(id);
    expect(persisted).toEqual([expect.objectContaining({ executionState: "claimed" })]);
    expect(restored).toBe(0);
    expect(restoredQueue.confirm(id as string)).toBeNull();
    expect(mocked).toHaveBeenCalledWith(
      expect.objectContaining({ action: "EXECUTION_UNCERTAIN", operationId: id })
    );
    await restoredQueue.flushPendingPersists();
  });

  it("Given an execution claim released before submission When release returns Then restart restores the pending operation", async () => {
    registerExecutor("released-swap", noopExecutor);
    const spend = { kind: "asset", asset: "USDC", amount: 5 } as const;
    const quote = { usd: 5, knownUsd: 5, priced: ["USDC"], text: "5 USDC, about $5.00" };
    const { id } = queue.enqueue(
      "released-swap",
      "Released swap",
      { amount: "1" },
      noopExecutor,
      undefined,
      spend,
      quote
    );
    await queue.claimForExecution(id as string);

    await queue.releaseExecuting(id as string);
    const persisted = JSON.parse(
      await readFile(join(tempHome, ".web3agent", "pending-ops.json"), "utf-8")
    ) as Array<{ executionState?: string }>;
    const restoredQueue = new ConfirmationQueueManager(true);
    const restored = await restoredQueue.loadQueue();

    expect(persisted).toEqual([expect.not.objectContaining({ executionState: "claimed" })]);
    expect(restored).toBe(1);
    expect(restoredQueue.list()).toMatchObject([{ id, spend, quote }]);
    await restoredQueue.flushPendingPersists();
  });

  it("deny returns false for unknown ID", () => {
    expect(queue.deny("nonexistent")).toBe(false);
  });

  it("rewrites pending-ops.json when legacy unrestorable entries are dropped on load", async () => {
    const pendingOpsDir = join(tempHome, ".web3agent");
    const pendingOpsPath = join(pendingOpsDir, "pending-ops.json");
    await mkdir(pendingOpsDir, { recursive: true });
    await writeFile(
      pendingOpsPath,
      JSON.stringify(
        [
          {
            id: "legacy-ccxt-op",
            version: VERSION,
            type: "ccxt_private_write",
            description: "Legacy CCXT write",
            params: {
              account: "binance_main",
              method: "createOrder",
              args: ["BTC/USDT", "limit", "buy", 0.001, 50000],
            },
            createdAt: new Date().toISOString(),
            ttlMs: 30 * 60 * 1000,
            riskLevel: "financial",
          },
        ],
        null,
        2
      )
    );

    const restored = await queue.loadQueue();
    expect(restored).toBe(0);
    expect(queue.list()).toEqual([]);

    await queue.flushPendingPersists();

    const rewritten = JSON.parse(await readFile(pendingOpsPath, "utf-8")) as unknown[];
    expect(rewritten).toEqual([]);
  });

  it.each([
    ["is past its TTL", { createdAt: new Date(Date.now() - 60 * 60 * 1000) }],
    ["comes from another version", { version: "0.6.3" }],
    ["names no version", { version: undefined }],
    ["doesn't say what it spends", { spend: undefined }],
    ["doesn't say what it was worth", { quote: undefined }],
    ["doesn't say what its value was made of", { quote: { usd: 5, knownUsd: 5, text: "$5" } }],
  ])("expires a saved operation that %s", async (_case, saved) => {
    const { appendAuditLog: appendAuditLogMock } = await import("../../src/wallet/audit.js");
    const mocked = vi.mocked(appendAuditLogMock);
    mocked.mockClear();
    registerExecutor("saved-swap", noopExecutor);
    const pendingOpsPath = join(tempHome, ".web3agent", "pending-ops.json");
    const operation = {
      id: "saved-op",
      type: "saved-swap",
      description: "Saved swap",
      params: { amount: "1" },
      createdAt: new Date(),
      ttlMs: 30 * 60 * 1000,
      version: VERSION,
      spend: { kind: "unknown" },
      quote: { usd: null, knownUsd: 0, priced: [], text: "value unknown" },
    };
    await writeFile(pendingOpsPath, JSON.stringify([{ ...operation, ...saved }]));

    expect(await queue.loadQueue()).toBe(0);

    await queue.flushPendingPersists();
    expect(JSON.parse(await readFile(pendingOpsPath, "utf-8"))).toEqual([]);
    expect(mocked.mock.calls).toEqual([
      [expect.objectContaining({ action: "EXPIRED", operationId: "saved-op" })],
    ]);
  });

  it("flushPendingPersists terminates even when persistQueue fails with a concurrent re-schedule", async () => {
    // Patch persistQueue on the instance prototype to:
    //   1. Trigger a concurrent schedulePersist() (simulating another enqueue() mid-flight),
    //      which sets persistNeeded=true while the chain still has persistScheduled=true.
    //   2. Then throw, landing in the catch arm.
    // Pre-fix: catch only clears persistScheduled, leaving persistNeeded=true on a
    //          resolved chain → infinite loop in flushPendingPersists.
    // Post-fix: catch also clears persistNeeded → loop exits.
    const proto = Object.getPrototypeOf(queue) as {
      persistQueue: () => Promise<void>;
    };
    const originalPersistQueue = proto.persistQueue;
    proto.persistQueue = async function (this: typeof queue) {
      // While persistScheduled=true and the chain is in-flight, fire a second
      // schedulePersist() by calling enqueue(). This sets persistNeeded=true but
      // returns early from schedulePersist() because persistScheduled is still true.
      this.enqueue("bridge", "Concurrent op during persist", {}, noopExecutor);
      throw new Error("injected persist failure");
    };

    try {
      queue.enqueue("swap", "First op", { amount: "1" }, noopExecutor);
      await expect(queue.flushPendingPersists()).resolves.toBeUndefined();
    } finally {
      proto.persistQueue = originalPersistQueue;
    }
  });

  it("flushPendingPersists returns immediately when nothing is pending", async () => {
    await expect(queue.flushPendingPersists()).resolves.toBeUndefined();
  });
});
