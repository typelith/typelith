// BE-6.5 / R72 (B74): only an error which proves that no entry exists may answer "missing".
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createReadonlyFs } from "../src/driver/project/readonly-fs.ts";
import { readIfExists } from "../src/driver/project/host-support.ts";
import { createNodeReadonlyFs } from "../../host-node/src/frontend-host.mjs";

const fail = code => { throw Object.assign(new Error(code + ": injected"), { code }); };
const broken = createReadonlyFs({ bytes: fail, text: fail, stat: fail, realpath: path => path });

describe("read errors keep their meaning (R72)", () => {
  for (const code of ["ENOENT", "ENOTDIR", "ENAMETOOLONG"]) {
    it(code + " is a missing candidate", () => {
      assert.equal(broken.readFileBytes(code), undefined);
      assert.equal(broken.readFileUtf8(code), undefined);
      assert.equal(broken.fileExists(code), false);
      assert.equal(broken.directoryExists(code), false);
      assert.equal(readIfExists(fail, code), undefined);
    });
  }
  for (const code of ["EACCES", "EPERM", "EMFILE", "ENFILE", "EIO", "ELOOP"]) {
    it(code + " propagates", () => {
      for (const read of [broken.readFileBytes, broken.readFileUtf8, broken.fileExists, broken.directoryExists]) {
        assert.throws(() => read(code), { code });
      }
      assert.throws(() => readIfExists(fail, code), { code });
    });
  }
  it("an error without a code propagates", () => {
    const fs = createReadonlyFs({ bytes() { throw new Error("odd"); }, text: fail, stat: fail, realpath: path => path });
    assert.throws(() => fs.readFileBytes("x"), /odd/);
  });
});

describe("the Node host on a real tree", () => {
  let root;
  const fs = createNodeReadonlyFs();
  before(() => {
    root = mkdtempSync(join(tmpdir(), "lith-readonly-fs-"));
    mkdirSync(join(root, "dir"));
    writeFileSync(join(root, "file"), "text");
    symlinkSync("file", join(root, "good"));
    symlinkSync("dir", join(root, "good-dir"));
    symlinkSync("absent", join(root, "dangling"));
  });
  after(() => rmSync(root, { recursive: true, force: true }));

  it("follows a valid link and treats a dangling one as missing", () => {
    assert.equal(fs.readFileUtf8(join(root, "good")), "text");
    assert.equal(fs.fileExists(join(root, "good")), true);
    assert.equal(fs.directoryExists(join(root, "good-dir")), true);
    assert.equal(fs.readFileUtf8(join(root, "dangling")), undefined);
    assert.equal(fs.fileExists(join(root, "dangling")), false);
    assert.equal(fs.directoryExists(join(root, "dangling")), false);
  });
  it("treats a path below a file as missing", () => {
    assert.equal(fs.readFileBytes(join(root, "file", "package.json")), undefined);
    assert.equal(fs.fileExists(join(root, "file", "package.json")), false);
  });
  it("tells a directory from a file and does not call it missing", () => {
    assert.equal(fs.fileExists(join(root, "dir")), false);
    assert.equal(fs.directoryExists(join(root, "dir")), true);
    assert.throws(() => fs.readFileUtf8(join(root, "dir")), { code: "EISDIR" });
  });
});
