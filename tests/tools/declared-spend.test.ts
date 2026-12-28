import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zeroAddress } from "viem";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const JOB_TOKEN = "0x5555555555555555555555555555555555555555";

vi.mock("../../src/utils/write.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/utils/write.js")>()),
  executeWrite: vi.fn(async () => ({ isError: false, content: [] })),
}));
vi.mock("../../src/acp/virtuals-contract.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/acp/virtuals-contract.js")>()),
  readAcpJob: async () => ({ paymentToken: JOB_TOKEN }),
}));
vi.mock("../../src/agdp/api.js", () => ({ getOfferingById: async () => null }));
vi.mock("../../src/tools/uniswap-v4/write-planner.js", () => ({
  prepareUniswapV4WritePlan: async () => ({}),
}));

import { USDC_ADDRESSES } from "../../src/acp/contract.js";
import { NO_SPEND, type Spend, UNKNOWN_SPEND, tokenSpend } from "../../src/policy/spend.js";
import type { Web3AgentRuntime } from "../../src/runtime/types.js";
import { executeWrite } from "../../src/utils/write.js";
import { getExecutor } from "../../src/wallet/confirmation.js";

const TOKEN = "0x2222222222222222222222222222222222222222";
const OTHER_TOKEN = "0x3333333333333333333333333333333333333333";
const SOMEONE = "0x4444444444444444444444444444444444444444";
const WALLET = "0x8fd379246834eac74B8419FfdA202CF8051F7A03";

const evmTransfer = { chainId: 8453, to: SOMEONE, tokenAddress: TOKEN, amount: "5000000" };
const orbsOrder = { chainId: 8453, fromToken: TOKEN, toToken: OTHER_TOKEN, fromAmount: "100" };
const job = { chainId: 8453, jobId: 7, amount: "25", expectedBudget: "25", deliverable: "done" };
const newJob = {
  chainId: 8453,
  provider: SOMEONE,
  evaluator: SOMEONE,
  description: "Work",
  expiryDuration: 3600,
  budget: "25",
};
const agent = {
  chainId: 8453,
  agentId: 7,
  name: "Agent",
  description: "Works",
  agentURI: "https://example.com/agent.json",
  value: 100,
};

const pool = {
  chainId: 4663,
  account: WALLET,
  poolKey: {
    currency0: { chainId: 4663, decimals: 18, kind: "native", name: "Ether", symbol: "ETH" },
    currency1: {
      address: TOKEN,
      chainId: 4663,
      decimals: 18,
      kind: "erc20",
      name: "Test",
      symbol: "TEST",
    },
    fee: 500,
    hooks: zeroAddress,
    tickSpacing: 60,
  },
  hookData: "0x",
  deadline: "4102444800",
  sourceBlock: { blockHash: `0x${"aa".repeat(32)}`, blockNumber: "16437583", chainId: 4663 },
};
const addLiquidity = {
  ...pool,
  tickLower: -120,
  tickUpper: 120,
  liquidity: "10",
  amount0Max: "100",
  amount1Max: "200",
  tokenId: "42",
};
const removeLiquidity = {
  ...pool,
  tokenId: "42",
  liquidity: "10",
  liquidityBps: 10_000,
  amount0Min: "0",
  amount1Min: "0",
};
const collectFees = { ...pool, kind: "collect", tokenId: "42" };
const bothPoolTokens: Spend = {
  kind: "tokens",
  chainId: 4663,
  amounts: [
    { token: zeroAddress, amount: "100" },
    { token: TOKEN, amount: "200" },
  ],
};

const CASES: [tool: string, input: Record<string, unknown>, spend: Spend][] = [
  [
    "evm_transfer_native",
    { chainId: 8453, to: SOMEONE, amount: "0.02" },
    tokenSpend(8453, zeroAddress, "20000000000000000"),
  ],
  ["evm_transfer_erc20", evmTransfer, tokenSpend(8453, TOKEN, "5000000")],
  [
    "evm_approve_token_spending",
    { ...evmTransfer, spenderAddress: SOMEONE },
    tokenSpend(8453, TOKEN, "5000000"),
  ],
  [
    "evm_write_contract",
    { chainId: 8453, contractAddress: SOMEONE, functionName: "run" },
    UNKNOWN_SPEND,
  ],
  [
    "evm_write_contract",
    { chainId: 8453, contractAddress: SOMEONE, functionName: "run", value: "0.02" },
    { ...tokenSpend(8453, zeroAddress, "20000000000000000"), partial: true } as Spend,
  ],
  ["evm_sign_message", { message: "Hello" }, UNKNOWN_SPEND],
  [
    "evm_sign_typed_data",
    { domainJson: "{}", typesJson: "{}", primaryType: "Permit", messageJson: "{}" },
    UNKNOWN_SPEND,
  ],

  [
    "lifi_execute_bridge",
    { ...orbsOrder, fromChainId: 8453, toChainId: 1 },
    tokenSpend(8453, TOKEN, "100"),
  ],
  ["orbs_swap", orbsOrder, tokenSpend(8453, TOKEN, "100")],
  ["orbs_place_order", orbsOrder, tokenSpend(8453, TOKEN, "100")],
  // It repeats until it has sold this much
  ["orbs_place_order", { ...orbsOrder, fromMaxAmount: "900" }, tokenSpend(8453, TOKEN, "900")],
  ["orbs_place_limit", { ...orbsOrder, toMinAmount: "1" }, tokenSpend(8453, TOKEN, "100")],
  // 100 is the total of all chunks
  ["orbs_place_twap", { ...orbsOrder, chunks: 4, fillDelay: 60 }, tokenSpend(8453, TOKEN, "100")],
  ["orbs_cancel_order", { chainId: 8453, digest: `0x${"ab".repeat(32)}` }, NO_SPEND],

  ["uniswap_v4_mint_position", { ...addLiquidity, kind: "mint" }, bothPoolTokens],
  ["uniswap_v4_increase_liquidity", { ...addLiquidity, kind: "increase" }, bothPoolTokens],
  ["uniswap_v4_collect_fees", { ...collectFees, recipient: WALLET }, NO_SPEND],
  ["uniswap_v4_collect_fees", { ...collectFees, recipient: SOMEONE }, UNKNOWN_SPEND],
  [
    "uniswap_v4_decrease_liquidity",
    { ...removeLiquidity, kind: "decrease", recipient: WALLET },
    NO_SPEND,
  ],
  [
    "uniswap_v4_decrease_liquidity",
    { ...removeLiquidity, kind: "decrease", recipient: SOMEONE },
    UNKNOWN_SPEND,
  ],
  ["uniswap_v4_burn_position", { ...removeLiquidity, kind: "burn" }, UNKNOWN_SPEND],

  ["erc8183_create_job", newJob, NO_SPEND],
  ["erc8183_set_budget", job, NO_SPEND],
  ["erc8183_fund_job", job, tokenSpend(8453, USDC_ADDRESSES[8453], "25")],
  ["erc8183_submit_job", job, NO_SPEND],
  ["erc8183_complete_job", job, NO_SPEND],
  ["erc8183_reject_job", job, NO_SPEND],
  ["erc8183_claim_refund", job, NO_SPEND],
  ["acp_create_job", newJob, NO_SPEND],
  ["acp_set_budget", job, NO_SPEND],
  // The job says which token it takes, not the caller
  ["acp_fund_job", job, tokenSpend(8453, JOB_TOKEN, "25")],
  ["acp_submit_job", job, NO_SPEND],
  ["acp_complete_job", job, UNKNOWN_SPEND],
  ["acp_reject_job", job, NO_SPEND],
  ["acp_claim_refund", job, NO_SPEND],
  ["agdp_hire_agent", { offeringId: "7", serviceRequirements: {} }, UNKNOWN_SPEND],
  ["erc8004_register_agent", agent, NO_SPEND],
  ["erc8004_update_agent", agent, NO_SPEND],
  ["erc8004_submit_feedback", agent, NO_SPEND],

  ["wallet_set_confirmation", { enabled: false }, NO_SPEND],
];

/** Tools with a spend of their own to work out. Their own tests check it. */
const CHECKED_ELSEWHERE = ["ccxt_private_write", "x402_fetch", "zeroex_swap"];

/** Risky tools that never reach executeWrite(). */
const SPENDS_NOTHING = [
  // These send what someone else signed. Our wallet signs nothing.
  "operation_resume",
  "orbs_submit_signed_order",
  "orbs_submit_signed_swap",
  // These change which wallet is used. A queued key must not reach the disk, so they have
  // no executor that a restart could restore.
  "wallet_activate",
  "wallet_delete",
];

/** Tools that change something, but nothing that needs a risk level. */
const HARMLESS = ["transaction_confirm", "transaction_deny", "wallet_deactivate"];

describe("tools that write", () => {
  let runtime: Web3AgentRuntime;
  let homeDir: string;

  beforeAll(async () => {
    homeDir = mkdtempSync(join(tmpdir(), "web3agent-spend-home-"));
    vi.stubEnv("HOME", homeDir);
    const { createRuntime } = await import("../../src/runtime/index.js");
    runtime = await createRuntime({
      env: {
        CHAIN_ID: "8453",
        PRIVATE_KEY: `0x${"a".repeat(64)}`,
        ACP_CONTRACT_ADDRESS: SOMEONE,
      },
    });
  }, 60_000);

  beforeEach(() => {
    vi.mocked(executeWrite).mockClear();
  });

  afterAll(async () => {
    await runtime.shutdown();
    vi.unstubAllEnvs();
    rmSync(homeDir, { recursive: true, force: true });
  });

  it.each(CASES)("%s says what it spends (case %#)", async (name, input, spend) => {
    const result = await runtime.invokeTool(name, input);
    expect(result.structuredContent).toMatchObject({ ok: true });
    expect(vi.mocked(executeWrite).mock.calls).toMatchObject([[{ toolName: name, spend }]]);
  });

  it.each([
    ["evm_transfer_erc20", evmTransfer, ["amount"]],
    ["evm_approve_token_spending", { ...evmTransfer, spenderAddress: SOMEONE }, ["amount"]],
    ["lifi_execute_bridge", { ...orbsOrder, fromChainId: 8453, toChainId: 1 }, ["fromAmount"]],
    ["zeroex_swap", { ...orbsOrder, chainId: 4663 }, ["fromAmount"]],
    ["orbs_swap", orbsOrder, ["fromAmount"]],
    ["orbs_place_order", orbsOrder, ["fromAmount", "fromMaxAmount", "outputLimit"]],
    ["orbs_place_order", orbsOrder, ["outputTriggerLower", "outputTriggerUpper"]],
    ["orbs_place_limit", { ...orbsOrder, toMinAmount: "1" }, ["fromAmount", "toMinAmount"]],
    ["orbs_place_twap", { ...orbsOrder, chunks: 4, fillDelay: 60 }, ["fromAmount"]],
    ["erc8183_set_budget", job, ["amount"]],
    ["erc8183_fund_job", job, ["expectedBudget"]],
    ["acp_create_job", newJob, ["budget"]],
    ["acp_set_budget", job, ["amount"]],
    ["acp_fund_job", job, ["amount"]],
    ["orbs_get_required_approvals", { ...orbsOrder, account: WALLET }, ["fromAmount"]],
    [
      "lifi_prepare_bridge_intent",
      { ...orbsOrder, fromChainId: 8453, toChainId: 1, account: WALLET },
      ["fromAmount", "approvalAmount"],
    ],
  ])("%s takes amounts only in smallest units (case %#)", async (name, input, amounts) => {
    for (const field of amounts) {
      for (const amount of ["1.5", "0x64", "-1", "1e3", ""]) {
        const { structuredContent } = await runtime.invokeTool(name, { ...input, [field]: amount });
        expect(structuredContent).toMatchObject({
          error: { code: "INVALID_PARAMS", message: expect.stringContaining(field) },
        });
      }
    }
    expect(executeWrite).not.toHaveBeenCalled();
  });

  const transfer = ["evm_transfer_native", evmTransfer, "amount"] as const;
  const call = [
    "evm_write_contract",
    { chainId: 8453, contractAddress: TOKEN, functionName: "deposit" },
    "value",
  ] as const;
  it.each([transfer, call])("%s takes only coin amounts that exist", async (name, input, field) => {
    const tooFine = ["0.0000000000000000006", "1.0000000000000000001", ".0000000000000000001"];
    for (const amount of [...tooFine, "-1", "1e3", "0x64", "0,5", ".", " 1", ""]) {
      const { structuredContent } = await runtime.invokeTool(name, { ...input, [field]: amount });
      expect(structuredContent).toMatchObject({
        error: { code: "INVALID_PARAMS", message: expect.stringContaining(field) },
      });
    }
    expect(executeWrite).not.toHaveBeenCalled();
  });

  it.each([
    ["2", "2000000000000000000"],
    ["0.05", "50000000000000000"],
    [".5", "500000000000000000"],
    ["5.", "5000000000000000000"],
    ["0.000000000000000001", "1"],
    ["1.50000000000000000000", "1500000000000000000"],
  ])("takes %s coins as %s of the smallest unit", async (amount, units) => {
    for (const [name, input, field] of [transfer, call]) {
      await runtime.invokeTool(name, { ...input, [field]: amount });
      const spend = vi.mocked(executeWrite).mock.lastCall?.[0].spend;
      expect(spend).toMatchObject({ amounts: [{ token: zeroAddress, amount: units }] });
    }
  });

  it("says who gets collected Uniswap fees", async () => {
    await runtime.invokeTool("uniswap_v4_collect_fees", { ...collectFees, recipient: SOMEONE });
    expect(vi.mocked(executeWrite).mock.calls[0][0].description).toContain(`paying ${SOMEONE}`);
  });

  it("covers every tool that can spend", () => {
    const risky = runtime.listTools().filter(({ riskLevel }) => riskLevel !== "safe");
    const covered = [...new Set(CASES.map(([name]) => name)), ...CHECKED_ELSEWHERE];
    expect(risky.map(({ name }) => name).sort()).toEqual([...covered, ...SPENDS_NOTHING].sort());
    // The queue can only restore writes whose executor it knows
    expect(covered.filter((name) => !getExecutor(name))).toEqual([]);
  });

  it("knows the risk of every tool that isn't read-only", () => {
    const unmarked = runtime
      .listTools()
      .filter(({ annotations, riskLevel }) => !annotations?.readOnlyHint && riskLevel === "safe");
    expect(unmarked.map(({ name }) => name).sort()).toEqual(HARMLESS);
  });
});
