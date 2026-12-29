import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, renameSync } from "node:fs";
import { join } from "node:path";
import { inject, isWatchMode } from "vitest";
import { withPackLock } from "./e2e/pack-mutex.js";

const ROOT = process.cwd();

/** All test files of a run share these packages. In watch mode a run doesn't end, so each packs. */
export const PACKS = join(inject("runFolder"), isWatchMode() ? `packs-${randomUUID()}` : "packs");

/** Fills a folder once. It only exists when it is complete, so an error makes the next one retry. */
export function fillOnce(folder: string, fill: (draft: string) => void): void {
  if (existsSync(folder)) return;
  const draft = mkdtempSync(`${folder}-draft-`);
  fill(draft);
  renameSync(draft, folder);
}

function packBoth(folder: string): void {
  for (const cwd of [ROOT, join(ROOT, "packages", "create-web3agent")]) {
    execSync(`pnpm pack --pack-destination ${folder}`, { cwd, stdio: "inherit" });
  }
}

// The prepack hook of `pnpm pack` builds the package. It invokes tsup with
// `clean: true`, which deletes `dist/` before recompiling. Two parallel
// callers would race on that directory and produce ENOENT, so everyone who
// writes or reads `dist/` holds the pack-mutex. No test builds it otherwise.
export function withBuiltArtifacts<T>(fn: () => T): T {
  return withPackLock(() => {
    fillOnce(PACKS, packBoth);
    return fn();
  });
}
