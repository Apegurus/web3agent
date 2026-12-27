import { type Account, type Hex, createPublicClient, erc20Abi } from "viem";
import { getChainById } from "../chains/registry.js";
import { createWalletClientForChain, getTransportForChain } from "../config/wallet-factory.js";
import { UNLIMITED } from "../policy/spend.js";

/** What UNI and COMP report for an allowance without a limit. */
const UNLIMITED_96_BITS = 2n ** 96n - 1n;

interface AllowanceRequest {
  chainId: number;
  account: Account;
  token: Hex;
  spender: Hex;
  amount: bigint;
}

async function raiseAllowance({ chainId, account, token, spender, amount }: AllowanceRequest) {
  const chain = getChainById(chainId);
  if (!chain) throw new Error(`Unsupported chain: ${chainId}`);
  const publicClient = createPublicClient({ chain, transport: getTransportForChain(chainId) });
  const walletClient = createWalletClientForChain(account, chainId);
  const erc20 = { address: token, abi: erc20Abi } as const;

  const allowance = await publicClient.readContract({
    ...erc20,
    functionName: "allowance",
    args: [account.address, spender],
  });
  if (allowance >= UNLIMITED || allowance === UNLIMITED_96_BITS) return;

  const total = allowance + amount;
  const approval = { ...erc20, functionName: "approve", account } as const;
  const approve = async (value: bigint) => {
    const hash = await walletClient.writeContract({ ...approval, args: [spender, value], chain });
    process.stderr.write(`[orbs] Approval of ${value} units of ${token} sent: ${hash}\n`);
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`Approval transaction ${hash} failed`);
  };

  // Some tokens, such as USDT on Ethereum, only change an allowance that is zero.
  const canRaise = () =>
    publicClient.simulateContract({ ...approval, args: [spender, total] }).then(
      () => true,
      () => false
    );
  if (allowance > 0n && !(await canRaise())) await approve(0n);
  await approve(total);
}

let lastChange: Promise<void> = Promise.resolve();

/**
 * Lets a contract take this much more of a token. Swaps and orders that aren't filled yet use the
 * same allowance, so the amount is added to it.
 */
export function addAllowance(request: AllowanceRequest): Promise<void> {
  // One after another: two at once would read the same allowance, and one amount would be lost.
  const change = lastChange.then(() => raiseAllowance(request));
  lastChange = change.catch(() => undefined);
  return change;
}
