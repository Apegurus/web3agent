import { verifyTypedData } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getActiveAccount: vi.fn(),
  getQuote: vi.fn(),
  swap: vi.fn(),
}));

vi.mock("../../../src/wallet/persistence.js", () => ({ getActiveAccount: mocks.getActiveAccount }));
vi.mock("../../../src/orbs/liquidity-hub.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/orbs/liquidity-hub.js")>()),
  getSdk: () => ({ getQuote: mocks.getQuote, swap: mocks.swap }),
  prepareSwap: async ({ fromToken }: { fromToken: string }) => ({ fromToken }),
}));

import { PERMIT2_ADDRESS } from "../../../src/orbs/liquidity-hub.js";
import { executeOrbsSwapNow } from "../../../src/tools/orbs/swaps.js";

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const WETH = "0x4200000000000000000000000000000000000006";
const SPENDER = "0xc19E284C8f5ccef721a761d0CA18dc8E9a612aFd";

const permit = {
  primaryType: "PermitWitnessTransferFrom",
  domain: { name: "Permit2", chainId: 8453, verifyingContract: PERMIT2_ADDRESS },
  types: {
    PermitWitnessTransferFrom: [
      { name: "permitted", type: "TokenPermissions" },
      { name: "spender", type: "address" },
      { name: "nonce", type: "uint256" },
      { name: "deadline", type: "uint256" },
    ],
    TokenPermissions: [
      { name: "token", type: "address" },
      { name: "amount", type: "uint256" },
    ],
  },
  message: {
    permitted: { token: USDC, amount: "50000000" },
    spender: SPENDER,
    nonce: "7",
    deadline: 4102444800,
  },
} as const;
const permitting = (permitted: object) => ({
  ...permit,
  message: { ...permit.message, permitted },
});

/** Everything as approved, but signed as something that isn't a permit for one transfer. */
const otherKind = {
  ...permit,
  primaryType: "Order",
  types: { ...permit.types, Order: permit.types.PermitWitnessTransferFrom },
};

const swap = () =>
  executeOrbsSwapNow({ chainId: 8453, fromToken: USDC, toToken: WETH, fromAmount: "50000000" });

describe("orbs_swap", () => {
  const account = privateKeyToAccount(`0x${"a".repeat(64)}`);
  const signTypedData = vi.fn(account.signTypedData);

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getActiveAccount.mockReturnValue({ ...account, signTypedData });
    mocks.swap.mockResolvedValue("0xabc");
  });

  it("signs a permit for the approved token and amount", async () => {
    mocks.getQuote.mockResolvedValue({ outAmount: "1", eip712: permit });
    const result = await swap();
    expect(result.structuredContent).toMatchObject({
      data: { status: "completed", txHash: "0xabc" },
    });
    const signature = mocks.swap.mock.calls[0]?.[1];
    expect(await verifyTypedData({ ...permit, address: account.address, signature })).toBe(true);
  });

  it.each([
    ["a larger amount", permitting({ token: USDC, amount: "50000001" })],
    ["a smaller amount", permitting({ token: USDC, amount: "49999999" })],
    ["another token", permitting({ token: WETH, amount: "50000000" })],
    ["several tokens", permitting([{ token: USDC, amount: "50000000" }])],
    ["no token", permitting({})],
    ["another kind of signature", otherKind],
    ["another chain", { ...permit, domain: { ...permit.domain, chainId: 1 } }],
    ["another contract", { ...permit, domain: { ...permit.domain, verifyingContract: USDC } }],
  ])("signs nothing when the swap service asks for %s", async (_case, eip712) => {
    mocks.getQuote.mockResolvedValue({ outAmount: "1", eip712 });
    const result = await swap();
    expect(result.structuredContent).toMatchObject({ error: { code: "ORBS_SWAP_ERROR" } });
    expect(signTypedData).not.toHaveBeenCalled();
    expect(mocks.swap).not.toHaveBeenCalled();
  });
});
