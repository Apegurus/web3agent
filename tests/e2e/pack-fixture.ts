import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ensureBuild, getBuildKey } from "../global-setup.js";
import { getPackWorkDir, withPackLock } from "./pack-mutex.js";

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
  const rootPackage = readPackageJson(join(ROOT, "package.json"));
  const createPackage = readPackageJson(join(ROOT, "packages", "create-web3agent", "package.json"));
  const packRoot = join(getPackWorkDir(), `packs-${getBuildKey(ROOT)}`);
  const rootTarball = join(packRoot, `web3agent-${rootPackage.version}.tgz`);
  const createTarball = join(packRoot, `create-web3agent-${createPackage.version}.tgz`);

  ensureBuild();
  withPackLock(() => {
    mkdirSync(packRoot, { recursive: true });
    if (!existsSync(rootTarball)) {
      execSync(`pnpm pack --pack-destination ${packRoot}`, { cwd: ROOT, stdio: "inherit" });
    }
    if (!existsSync(createTarball)) {
      execSync(`pnpm pack --pack-destination ${packRoot}`, {
        cwd: join(ROOT, "packages", "create-web3agent"),
        stdio: "inherit",
      });
    }
  });

  return { rootTarball, createTarball };
}
