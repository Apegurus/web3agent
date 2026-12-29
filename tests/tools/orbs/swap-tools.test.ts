import { maxUint256, verifyTypedData } from "viem";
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
const FILLER = "0x9B350b26B82F3c088e1C0C345a904ee5EB655E15";

/** `fields("address token", "uint256 amount")` defines a part of a typed message. */
function fields(...list: string[]) {
  return list.map((field) => {
    const [type, name] = field.split(" ");
    return { name, type };
  });
}

const PERMITTED = fields("address token", "uint256 amount");
const PERMIT = [
  ...fields("TokenPermissions permitted", "address spender", "uint256 nonce"),
  ...fields("uint256 deadline", "ExclusiveDutchOrder witness"),
];

/** What Orbs sent for a swap on Base in December 2026, with a round amount and nonce. */
const permit = {
  primaryType: "PermitWitnessTransferFrom" as const,
  domain: { name: "Permit2", chainId: 8453, verifyingContract: PERMIT2_ADDRESS },
  types: {
    PermitWitnessTransferFrom: PERMIT,
    TokenPermissions: PERMITTED,
    ExclusiveDutchOrder: [
      ...fields("OrderInfo info", "uint256 decayStartTime", "uint256 decayEndTime"),
      ...fields("address exclusiveFiller", "uint256 exclusivityOverrideBps"),
      ...fields("address inputToken", "uint256 inputStartAmount", "uint256 inputEndAmount"),
      ...fields("DutchOutput[] outputs"),
    ],
    OrderInfo: [
      ...fields("address reactor", "address swapper", "uint256 nonce", "uint256 deadline"),
      ...fields("address additionalValidationContract", "bytes additionalValidationData"),
    ],
    DutchOutput: [
      ...fields("address token", "uint256 startAmount", "uint256 endAmount", "address recipient"),
    ],
  },
  message: {
    permitted: { token: USDC, amount: "50000000" },
    spender: SPENDER,
    nonce: "7",
    deadline: 4102444800,
    witness: {
      info: {
        reactor: SPENDER,
        swapper: "0x1111111111111111111111111111111111111111",
        nonce: "7",
        deadline: 4102444800,
        additionalValidationContract: FILLER,
        additionalValidationData: "0x5a",
      },
      decayStartTime: 1798399276,
      decayEndTime: 1798399276,
      exclusiveFiller: FILLER,
      exclusivityOverrideBps: "0",
      inputToken: USDC,
      inputStartAmount: "50000000",
      inputEndAmount: "50000000",
      outputs: [
        {
          token: WETH,
          startAmount: "16600000000000000",
          endAmount: "16600000000000000",
          recipient: "0x1111111111111111111111111111111111111111",
        },
      ],
    },
  },
};
const permitting = (permitted: object) => ({
  ...permit,
  message: { ...permit.message, permitted },
});
const definedAs = (types: object) => ({ ...permit, types: { ...permit.types, ...types } });

/** Everything as approved, but signed as something that isn't a permit for one transfer. */
const otherKind = { ...definedAs({ Order: PERMIT }), primaryType: "Order" };

const numberForSwap = {
  ...definedAs({
    PermitWitnessTransferFrom: [...PERMIT.slice(0, 4), ...fields("uint256 witness")],
  }),
  message: { ...permit.message, witness: "1" },
};

/**
 * Reads like the approved permit, and its fields have the usual types. But Permit2 goes by position,
 * so this signature lets the address in `a` take an unlimited amount.
 */
const HIDDEN = "permitted,address spender,uint256 nonce,uint256 deadline,uint256 x";
const disguised = {
  ...definedAs({
    PermitWitnessTransferFrom: [
      { name: HIDDEN, type: "TokenPermissions" },
      ...fields("address a", "uint256 b", "uint256 c", "TokenPermissions permitted"),
    ],
  }),
  message: {
    permitted: { token: USDC, amount: "50000000" },
    [HIDDEN]: { token: USDC, amount: maxUint256.toString() },
    a: "0x2222222222222222222222222222222222222222",
    b: "7",
    c: "4102444800",
  },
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
    ["a contract with another name", { ...permit, domain: { ...permit.domain, name: "Other" } }],
    ["an unlimited amount under a made-up field name", disguised],
    ["a permit without a swap", definedAs({ PermitWitnessTransferFrom: PERMIT.slice(0, 4) })],
    ["a permit with a number in place of the swap", numberForSwap],
    ["a swap with other fields", definedAs({ DutchOutput: fields("address token") })],
    ["a contract with a version", { ...permit, domain: { ...permit.domain, version: "1" } }],
    ["a contract defined in another way", definedAs({ EIP712Domain: fields("string name") })],
    [
      "a permit with one more field",
      definedAs({ PermitWitnessTransferFrom: [...PERMIT, ...fields("uint256 x")] }),
    ],
    ["the amount in place of the token", definedAs({ TokenPermissions: [...PERMITTED].reverse() })],
    [
      "an amount of another type",
      definedAs({ TokenPermissions: fields("address token", "uint160 amount") }),
    ],
    [
      "one more field next to the amount",
      definedAs({ TokenPermissions: [...PERMITTED, ...fields("uint256 x")] }),
    ],
  ])("signs nothing when the swap service asks for %s", async (_case, eip712) => {
    mocks.getQuote.mockResolvedValue({ outAmount: "1", eip712 });
    const result = await swap();
    expect(result.structuredContent).toMatchObject({ error: { code: "ORBS_SWAP_ERROR" } });
    expect(signTypedData).not.toHaveBeenCalled();
    expect(mocks.swap).not.toHaveBeenCalled();
  });
});
