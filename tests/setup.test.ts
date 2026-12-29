import { readdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { expect, inject, it } from "vitest";

it("gives every test file an empty home folder and an empty temp folder", () => {
  for (const folder of [homedir(), tmpdir()]) {
    expect(folder).toContain(inject("runFolder"));
    expect(readdirSync(folder)).toEqual([]);
  }
  expect(homedir()).not.toBe(tmpdir());
});
