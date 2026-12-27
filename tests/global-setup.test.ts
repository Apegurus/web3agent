import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { getBuildKey } from "./global-setup.js";

const root = mkdtempSync(join(tmpdir(), "web3agent-build-key-"));
const getKey = () => getBuildKey(root);

function git(...args: string[]) {
  const user = ["-c", "user.name=Test", "-c", "user.email=test@example.test"];
  execFileSync("git", [...user, ...args], { cwd: root, stdio: "ignore" });
}

function write(file: string, content: string) {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), content);
}

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("getBuildKey", () => {
  it("changes with everything that a build can see, and with nothing else", () => {
    git("init", "--quiet");
    write(".gitignore", "dist/\n");
    write("src/index.ts", "1");
    git("add", ".");
    git("commit", "--quiet", "-m", "first");
    const keys = [getKey()];

    write("src/index.ts", "2");
    keys.push(getKey());
    write("src/new.ts", "1");
    keys.push(getKey());
    write("src/new.ts", "2");
    keys.push(getKey());
    git("add", ".");
    keys.push(getKey());
    expect(new Set(keys).size).toBe(5);

    write("dist/index.js", "built");
    write("tests/index.test.ts", "1");
    expect(getKey()).toBe(keys.at(-1));
  });
});
