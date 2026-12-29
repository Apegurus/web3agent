import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fillOnce, getBuildKey, isBuilt, recordBuild } from "./global-setup.js";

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

beforeAll(() => {
  git("init", "--quiet");
  write(".gitignore", "dist/\n");
  write("src/index.ts", "1");
  git("add", ".");
  git("commit", "--quiet", "-m", "first");
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("getBuildKey", () => {
  it("changes with everything that a build can see, and with nothing else", () => {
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

describe("isBuilt", () => {
  it("notices when the built files belong to other source files", () => {
    const build = (code: string) => recordBuild(root, () => write("dist/index.js", code));
    write("src/index.ts", "A");
    expect(isBuilt(root)).toBe(false);
    build("A");
    expect(isBuilt(root)).toBe(true);

    write("src/index.ts", "B");
    expect(isBuilt(root)).toBe(false);
    build("B");
    write("src/index.ts", "A");
    expect(isBuilt(root)).toBe(false);

    // pnpm pack builds without telling us
    write("dist/index.js", "A");
    write("dist/index.d.ts", "in another order");
    expect(isBuilt(root)).toBe(true);
    rmSync(join(root, "dist"), { recursive: true });
    expect(isBuilt(root)).toBe(false);
  });

  it("doesn't trust a build when a source file changed in the meantime", () => {
    write("src/index.ts", "A");
    recordBuild(root, () => {
      write("src/index.ts", "B");
      write("dist/index.js", "a mix");
    });
    expect(isBuilt(root)).toBe(false);
    write("src/index.ts", "A");
    expect(isBuilt(root)).toBe(false);
  });
});

describe("fillOnce", () => {
  /** Packs the source file, and maybe changes it on the way. */
  function pack(changeTo?: string): string {
    const folder = fillOnce(root, "packs", (draft) => {
      if (changeTo) write("src/index.ts", changeTo);
      writeFileSync(join(draft, "pack"), readFileSync(join(root, "src/index.ts")));
    });
    return readFileSync(join(folder, "pack"), "utf-8");
  }

  it("keeps the files of every state of the source files", () => {
    write("src/index.ts", "C");
    expect(pack()).toBe("C");
    write("src/index.ts", "D");
    expect(pack()).toBe("D");
    write("src/index.ts", "C");
    expect(pack("never packed")).toBe("C");
  });

  it("keeps nothing when a source file changed in the meantime", () => {
    write("src/index.ts", "E");
    expect(() => pack("F")).toThrow("Run the tests again");
    write("src/index.ts", "E");
    expect(pack()).toBe("E");
  });
});
