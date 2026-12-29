import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ensureBuild, fillOnce } from "../global-setup.js";
import { withPackLock } from "./pack-mutex.js";

const ROOT = process.cwd();

interface PackageJson {
  readonly version: string;
}

export interface PackedTarballs {
  readonly rootTarball: string;
  readonly createTarball: string;
}

function readPackageJson(path: string): PackageJson {
  return JSON.parse(readFileSync(path, "utf-8")) as PackageJson;
}

export function ensurePackedTarballs(): PackedTarballs {
  const createRoot = join(ROOT, "packages", "create-web3agent");
  ensureBuild();
  const packs = withPackLock(() =>
    fillOnce(ROOT, "packs", (folder) => {
      for (const cwd of [ROOT, createRoot]) {
        execSync(`pnpm pack --pack-destination ${folder}`, { cwd, stdio: "inherit" });
      }
    })
  );
  const { version: rootVersion } = readPackageJson(join(ROOT, "package.json"));
  const { version: createVersion } = readPackageJson(join(createRoot, "package.json"));

  return {
    rootTarball: join(packs, `web3agent-${rootVersion}.tgz`),
    createTarball: join(packs, `create-web3agent-${createVersion}.tgz`),
  };
}
