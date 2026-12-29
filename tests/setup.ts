import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { expect, inject } from "vitest";

/** These run pnpm or npm, which keep their caches in the home folder, and share one build. */
const RUNS_PACKAGE_MANAGER =
  /\/tests\/(e2e\/(?!browser-|cli-)|uniswap-v4\/sdk-(adapter-bundling|bundling-boundary|vectors-freshness))/;

// A test must not change the wallet, the waiting writes, or the spending record of whoever runs it.
if (!RUNS_PACKAGE_MANAGER.test(expect.getState().testPath ?? "")) {
  const home = mkdtempSync(join(inject("runFolder"), "home-"));
  const temp = mkdtempSync(join(inject("runFolder"), "temp-"));
  // Windows reads USERPROFILE and TEMP
  Object.assign(process.env, { HOME: home, USERPROFILE: home, TMPDIR: temp, TEMP: temp });
}
