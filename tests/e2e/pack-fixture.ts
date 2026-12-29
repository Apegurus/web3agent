import { readdirSync } from "node:fs";
import { join } from "node:path";
import { PACKS, withBuiltArtifacts } from "../global-setup.js";

export interface PackedTarballs {
  readonly rootTarball: string;
  readonly createTarball: string;
}

export function ensurePackedTarballs(): PackedTarballs {
  return withBuiltArtifacts(() => {
    // create-web3agent-<version>.tgz and web3agent-<version>.tgz
    const [createTarball, rootTarball] = readdirSync(PACKS)
      .sort()
      .map((name) => join(PACKS, name));
    return { rootTarball, createTarball };
  });
}
