import { execFileSync, execSync } from "node:child_process";
import { type Hash, createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { getPackWorkDir, withPackLock } from "./e2e/pack-mutex.js";

const ROOT = process.cwd();

function addFiles(hash: Hash, folder: string, files: string[]): void {
  for (const file of files.sort()) {
    const path = join(folder, file);
    if (lstatSync(path).isFile()) hash.update(file).update(readFileSync(path));
  }
}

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
  addFiles(hash, root, newFiles.filter(Boolean));
  return hash.digest("hex").slice(0, 16);
}

/** Changes with the code that a build writes. The type files can differ from build to build. */
function getOutputKey(root: string): string {
  const hash = createHash("sha256");
  for (const folder of [join(root, "dist"), join(root, "packages", "create-web3agent", "dist")]) {
    if (!existsSync(folder)) continue;
    const files = readdirSync(folder, { recursive: true, encoding: "utf8" });
    const code = files.filter((file) => file.endsWith(".js"));
    addFiles(hash, folder, code);
  }
  return hash.digest("hex");
}

const getStampPath = (root: string) => join(getPackWorkDir(), `build-${getBuildKey(root)}.stamp`);

/** Says whether the built files belong to the source files. Other source files can be built in between. */
export function isBuilt(root: string): boolean {
  const stampPath = getStampPath(root);
  return existsSync(stampPath) && readFileSync(stampPath, "utf-8") === getOutputKey(root);
}

/** Builds, and remembers for which source files, unless one of them changed in the meantime. */
export function recordBuild(root: string, build: () => void): void {
  const stampPath = getStampPath(root);
  build();
  if (getStampPath(root) === stampPath) writeFileSync(stampPath, getOutputKey(root), "utf-8");
}

/** Fills a folder once per state of the source files, unless one of them changed in the meantime. */
export function fillOnce(root: string, name: string, fill: (folder: string) => void): string {
  const key = getBuildKey(root);
  const folder = join(getPackWorkDir(), `${name}-${key}`);
  if (existsSync(folder)) return folder;
  const draft = mkdtempSync(join(getPackWorkDir(), `${name}-draft-`));
  try {
    fill(draft);
    if (getBuildKey(root) !== key) {
      throw new Error("A source file changed in the meantime. Run the tests again.");
    }
    renameSync(draft, folder);
  } finally {
    rmSync(draft, { recursive: true, force: true });
  }
  return folder;
}

// Both `pnpm build` and `pnpm pack` (whose prepack hook re-runs the build)
// invoke tsup with `clean: true`, which deletes `dist/` before recompiling.
// Two parallel callers — even one build + one pack — race on that directory
// and produce ENOENT. The pack-mutex serializes both operations on the same
// lock since they share the dist/ contention domain.
function ensureBuildLocked(): void {
  if (isBuilt(ROOT)) return;
  recordBuild(ROOT, () => execSync("pnpm build", { cwd: ROOT, stdio: "inherit" }));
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
