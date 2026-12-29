import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { expect, inject } from "vitest";

/** These run pnpm or npm, which keep their caches in the home folder, or share one build. */
const RUNS_PACKAGE_MANAGER = [
  /\/e2e\/(consumer-install|host-matrix|packaging|web3agent-create-cli-install)\./,
  /\/e2e\/create-web3agent-(bin-symlink|generated-projects)\./,
  /\/uniswap-v4\/sdk-(adapter-bundling|bundling-boundary|vectors-freshness)\./,
];
const testPath = expect.getState().testPath ?? "";

// A test must not change the wallet, the waiting writes, or the spending record of whoever runs it.
if (!RUNS_PACKAGE_MANAGER.some((files) => files.test(testPath))) {
  const home = mkdtempSync(join(inject("runFolder"), "home-"));
  const temp = mkdtempSync(join(inject("runFolder"), "temp-"));
  // Windows reads USERPROFILE and TEMP
  Object.assign(process.env, { HOME: home, USERPROFILE: home, TMPDIR: temp, TEMP: temp });
}
