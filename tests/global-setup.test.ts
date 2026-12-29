import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { doOnce } from "./global-setup.js";

/** Some file systems only measure hundredths of a second. */
const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);

describe("doOnce", () => {
  let root = "";

  function write(file: string, content = "") {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), content);
  }

  /** Says whether it was done now. */
  function build(action?: () => void): boolean {
    let isDone = false;
    pause();
    doOnce(root, basename(root), () => {
      isDone = true;
      action?.();
    });
    return isDone;
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "web3agent-once-"));
    write(".gitignore", "dist/\n");
    write("src/index.ts", "A");
    write("src/old.ts");
    execFileSync("git", ["init", "--quiet"], { cwd: root });
    execFileSync("git", ["add", "."], { cwd: root });
  });

  it("does it again only after a change that a build can see", () => {
    expect(build()).toBe(true);
    write("dist/index.js");
    write("tests/index.test.ts");
    expect(build()).toBe(false);

    const changes = [
      () => write("src/index.ts", "B"),
      () => write("src/new.ts"),
      () => rmSync(join(root, "src/old.ts")),
    ];
    for (const change of changes) {
      change();
      expect(build()).toBe(true);
      expect(build()).toBe(false);
    }
  });

  it("does it again when a file changed in the meantime, even if that was undone", () => {
    build(() => {
      write("src/index.ts", "B");
      write("src/index.ts", "A");
      utimesSync(join(root, "src/index.ts"), 0, 0);
      pause();
    });
    expect(build()).toBe(true);
    expect(build()).toBe(false);
  });

  it("does it again after an error", () => {
    const fail = () => {
      throw new Error("no space left");
    };
    expect(() => build(fail)).toThrow("no space left");
    expect(build()).toBe(true);
  });
});
