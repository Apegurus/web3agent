import { execFileSync, execSync } from "node:child_process";
import { lstatSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { inject } from "vitest";
import { withPackLock } from "./e2e/pack-mutex.js";

const ROOT = process.cwd();

/** An edit that was undone counts too. A deleted file has the time of its folder. */
function getLastChange(path: string): number {
  return lstatSync(path, { throwIfNoEntry: false })?.ctimeMs ?? getLastChange(dirname(path));
}

/** Lists everything outside of the tests that a build can see. */
function listSourceFiles(root: string): string[] {
  const options = ["--cached", "--others", "--exclude-standard", "-z", "--", ".", ":!tests"];
  const files = execFileSync("git", ["ls-files", ...options], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: Number.POSITIVE_INFINITY,
  });
  return files.split("\0").filter(Boolean);
}

/**
 * Does something once for all test files of a run, and again when a source file has changed since
 * it began. The next run starts from scratch.
 */
export function doOnce(root: string, name: string, action: () => void): void {
  const began = join(inject("runFolder"), `${name}.began`);
  const done = join(inject("runFolder"), `${name}.done`);
  const doneAt = lstatSync(done, { throwIfNoEntry: false })?.mtimeMs ?? 0;
  if (listSourceFiles(root).every((file) => getLastChange(join(root, file)) < doneAt)) return;
  writeFileSync(began, new Date().toISOString());
  action();
  renameSync(began, done);
}

// Both `pnpm build` and `pnpm pack` (whose prepack hook re-runs the build)
// invoke tsup with `clean: true`, which deletes `dist/` before recompiling.
// Two parallel callers — even one build + one pack — race on that directory
// and produce ENOENT. The pack-mutex serializes both operations on the same
// lock since they share the dist/ contention domain.
export function withBuiltArtifacts<T>(fn: () => T): T {
  return withPackLock(() => {
    doOnce(ROOT, "build", () => execSync("pnpm build", { cwd: ROOT, stdio: "inherit" }));
    return fn();
  });
}
