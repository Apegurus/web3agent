import { execSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { inject } from "vitest";
import { doOnce, withBuiltArtifacts } from "../global-setup.js";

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
  const folder = join(inject("runFolder"), "packs");
  withBuiltArtifacts(() =>
    doOnce(ROOT, "packs", () => {
      mkdirSync(folder, { recursive: true });
      for (const cwd of [ROOT, createRoot]) {
        execSync(`pnpm pack --pack-destination ${folder}`, { cwd, stdio: "inherit" });
      }
    })
  );
  const { version: rootVersion } = readPackageJson(join(ROOT, "package.json"));
  const { version: createVersion } = readPackageJson(join(createRoot, "package.json"));

  return {
    rootTarball: join(folder, `web3agent-${rootVersion}.tgz`),
    createTarball: join(folder, `create-web3agent-${createVersion}.tgz`),
  };
}
