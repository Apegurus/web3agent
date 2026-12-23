import type { ToolBase } from "@goat-sdk/core";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GoatProvider } from "../../src/goat/provider.js";
import { GOAT_READ_ONLY_TOOLS } from "../../src/goat/read-only-tools.js";
import { type GoatToolSnapshot, buildGoatTools } from "../../src/goat/toolset.js";

const wallet = vi.hoisted(() => ({ account: undefined as unknown }));

// The real GOAT plugins load here, with an active wallet and every optional API key, because that
// is when GOAT offers the most tools.
vi.mock("../../src/goat/toolset.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/goat/toolset.js")>();
  return { ...actual, buildGoatTools: vi.fn(actual.buildGoatTools) };
});

// This plugin's CommonJS build does not parse, so load its ES module build. tsup.config.ts bundles
// the plugin for the same reason.
vi.mock(
  "@goat-sdk/plugin-erc721",
  () => import("../../node_modules/@goat-sdk/plugin-erc721/dist/index.mjs")
);

vi.mock("../../src/wallet/persistence.js", () => ({
  getWalletState: vi.fn(() => ({ mode: "private-key", chainId: 8453 })),
  getActiveAccount: vi.fn(() => wallet.account),
}));

/** Every GOAT tool that sends, approves, signs or trades. */
const WRITE_TOOLS = [
  "0x_swap",
  "add_liquidity_to_balancer",
  "approve",
  "approve_token_evm",
  "remove_liquidity_from_balancer",
  "revoke_approval",
  "revoke_token_approval_evm",
  "send_token",
  "sign_message",
  "sign_typed_data_evm",
  "swap_on_balancer",
  "transfer",
  "transfer_from",
  "uniswap_check_approval",
  "uniswap_swap_tokens",
];

const sorted = (names: Iterable<string>): string[] => [...new Set(names)].sort();

describe("GOAT tools run with the active wallet", () => {
  const provider = new GoatProvider();
  let offered: ToolBase[];
  let snapshot: GoatToolSnapshot | undefined;

  beforeAll(async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network disabled in tests")));
    wallet.account = privateKeyToAccount(generatePrivateKey());
    await provider.initialize({
      chainId: 8453,
      privateKey: undefined,
      mnemonic: undefined,
      walletAccountIndex: 0,
      walletAddressIndex: 0,
      rpcUrl: undefined,
      chainRpcUrls: {},
      confirmWrites: true,
      confirmTtlMinutes: 30,
      etherscanApiKey: undefined,
      lifiApiKey: undefined,
      zeroxApiKey: "test-key",
      coingeckoApiKey: "test-key",
      orbsPartner: undefined,
    });
    offered = await vi.mocked(buildGoatTools).mock.results[0]?.value;
    snapshot = provider.getReferenceSnapshot();
  }, 60_000);

  afterAll(() => {
    provider.shutdown();
    vi.unstubAllGlobals();
  });

  it("exposes exactly the reviewed lookup tools", () => {
    expect(sorted(provider.getAllToolNames())).toEqual(sorted(GOAT_READ_ONLY_TOOLS));
  });

  it("leaves no GOAT tool unreviewed", () => {
    const names = offered.map((tool) => tool.name);

    expect(sorted(names.filter((name) => !GOAT_READ_ONLY_TOOLS.has(name)))).toEqual(WRITE_TOOLS);
  });

  it.each(WRITE_TOOLS)("cannot run %s", async (name) => {
    await expect(snapshot?.toolHandler(name, {})).rejects.toThrow(`Tool ${name} not found`);
  });
});
