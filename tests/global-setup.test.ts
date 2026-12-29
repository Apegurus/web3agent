import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fillOnce } from "./global-setup.js";

describe("fillOnce", () => {
  let folder = "";
  const fill = vi.fn((draft: string) => writeFileSync(join(draft, "package.tgz"), ""));

  beforeEach(() => {
    folder = join(mkdtempSync(join(tmpdir(), "web3agent-once-")), "packs");
    fill.mockClear();
  });

  it("fills a folder only once", () => {
    fillOnce(folder, fill);
    fillOnce(folder, fill);
    expect(fill).toHaveBeenCalledTimes(1);
    expect(readdirSync(folder)).toEqual(["package.tgz"]);
  });

  it("starts anew after an error", () => {
    const fail = (draft: string) => {
      writeFileSync(join(draft, "half-a-package.tgz"), "");
      throw new Error("no space left");
    };
    expect(() => fillOnce(folder, fail)).toThrow("no space left");
    expect(existsSync(folder)).toBe(false);

    fillOnce(folder, fill);
    expect(readdirSync(folder)).toEqual(["package.tgz"]);
  });
});
