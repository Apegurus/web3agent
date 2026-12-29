import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GlobalSetupContext } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    runFolder: string;
  }
}

/** Makes one folder for everything that the test files write, and removes it after the last one. */
export default function setup({ provide }: GlobalSetupContext): () => void {
  const runFolder = mkdtempSync(join(tmpdir(), "web3agent-tests-"));
  provide("runFolder", runFolder);
  return () => rmSync(runFolder, { recursive: true, force: true, maxRetries: 3 });
}
