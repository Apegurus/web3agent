import { AsyncLocalStorage } from "node:async_hooks";
import type { Account } from "viem";

const SIGNING_MINUTES = 10;

/** When the current write passed its last check of approval and spending limits. */
const writeStart = new AsyncLocalStorage<number>();

/** Runs a write that can sign only for a while. */
export function withSigningTime<T>(write: () => Promise<T>): Promise<T> {
  return writeStart.run(Date.now(), write);
}

/**
 * An account that stops signing when the current write takes too long. A busy server can ask for a
 * wait of hours, and a laptop can go to sleep. A write that goes out after that is a surprise, and
 * it is paid twice if somebody asked for it again.
 */
export function limitSigningTime(account: Account): Account {
  if (account.type !== "local") return account;
  const limit = <Params extends unknown[], Result>(
    sign: (...params: Params) => Promise<Result>
  ) => {
    return async (...params: Params): Promise<Result> => {
      const start = writeStart.getStore();
      if (start !== undefined && Date.now() - start >= SIGNING_MINUTES * 60_000) {
        throw new Error(
          `web3agent stopped this write because it started more than ${SIGNING_MINUTES} minutes ago. Look at the wallet's latest transactions before you ask for it again.`
        );
      }
      return await sign(...params);
    };
  };
  return {
    ...account,
    ...(account.sign && { sign: limit(account.sign) as typeof account.sign }),
    ...(account.signAuthorization && { signAuthorization: limit(account.signAuthorization) }),
    signMessage: limit(account.signMessage),
    signTransaction: limit(account.signTransaction) as typeof account.signTransaction,
    signTypedData: limit(account.signTypedData) as typeof account.signTypedData,
  };
}
