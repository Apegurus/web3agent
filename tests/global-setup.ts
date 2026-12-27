import { execFileSync, execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getPackWorkDir, withPackLock } from "./e2e/pack-mutex.js";

const ROOT = process.cwd();

/** Changes with the commit, and with every edited or new file outside of the tests. */
export function getBuildKey(root: string): string {
  const git = (...args: string[]) =>
    execFileSync("git", [...args, "--", ".", ":!tests"], {
      cwd: root,
      maxBuffer: Number.POSITIVE_INFINITY,
      stdio: ["ignore", "pipe", "ignore"],
    });
  const hash = createHash("sha256")
    .update(git("log", "-1", "--format=%H"))
    .update(git("diff", "HEAD", "--binary"));
  const newFiles = git("ls-files", "--others", "--exclude-standard", "-z").toString().split("\0");
  for (const file of newFiles.filter(Boolean)) {
    const path = join(root, file);
    if (lstatSync(path).isFile()) hash.update(file).update(readFileSync(path));
  }
  return hash.digest("hex").slice(0, 16);
}

function buildOutputsExist(): boolean {
  return (
    existsSync(join(ROOT, "dist", "cli.js")) &&
    existsSync(join(ROOT, "dist", "index.js")) &&
    existsSync(join(ROOT, "packages", "create-web3agent", "dist", "index.js"))
  );
}

// Both `pnpm build` and `pnpm pack` (whose prepack hook re-runs the build)
// invoke tsup with `clean: true`, which deletes `dist/` before recompiling.
// Two parallel callers — even one build + one pack — race on that directory
// and produce ENOENT. The pack-mutex serializes both operations on the same
// lock since they share the dist/ contention domain.
function ensureBuildLocked(): void {
  const stampPath = join(getPackWorkDir(), `build-${getBuildKey(ROOT)}.stamp`);
  if (existsSync(stampPath) && buildOutputsExist()) return;
  execSync("pnpm build", {
    cwd: ROOT,
    stdio: "inherit",
  });
  writeFileSync(stampPath, `${new Date().toISOString()}\n`, "utf-8");
}

export function ensureBuild(): void {
  withPackLock(ensureBuildLocked);
}

export function withBuiltArtifacts<T>(fn: () => T): T {
  return withPackLock(() => {
    ensureBuildLocked();
    return fn();
  });
}
