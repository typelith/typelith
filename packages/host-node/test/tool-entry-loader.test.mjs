import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const LITH = join(dirname(fileURLToPath(import.meta.url)), "../../..");

describe("plain-node entry points load the compiler", () => {
  it("tests/lapis-probe/census.mjs prints its usage (exit 2) without platform shims", () => {
    const r = spawnSync(process.execPath, ["--no-warnings", join(LITH, "tests/lapis-probe/census.mjs")], { encoding: "utf8" });
    assert.doesNotMatch(r.stderr, /ERR_UNSUPPORTED_ESM_URL_SCHEME/);
    assert.match(r.stderr, /census\.mjs <tsconfig>/);
    assert.equal(r.status, 2);
  });
});

describe("the loader hook only resolves", () => {
  it("runs a .ts entry through Node's own type stripping without loading the typescript package", () => {
    const hook = join(LITH, "packages/host-node/src/ts-loader.mjs");
    const entry = join(LITH, "packages/host-node/test/fixtures/strip-probe.ts");
    const r = spawnSync(process.execPath, ["--no-warnings", "--import", hook, entry], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "ts-loaded:false x:1");
  });
});

describe("the Node typed-macro loader installs the loader hook itself", () => {
  it("loads a .ts macro under node_modules/ (with a ./x.js specifier) in a process started without --import ts-loader.mjs", async () => {
    const { mkdtempDisposableSync, mkdirSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-macro-loader-"));
    const root = tmp.path;
    const pkg = join(root, "node_modules/probe-macro");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, "helper.ts"), "export const tag: string = 'helper';\n");
    writeFileSync(join(pkg, "macro.ts"), "import { tag } from './helper.js';\ninterface Site { name: string }\nexport function macro(site: Site): string { return `${tag}:${site.name}`; }\n");
    const loader = join(LITH, "packages/host-node/src/typed-macro.mjs");
    const probe = `const { loadNodeTypedMacro } = await import(${JSON.stringify(loader)});
        const m = await loadNodeTypedMacro(${JSON.stringify(join(pkg, "macro.ts"))});
        console.log(m.exports.macro({ name: "x" }), [...m.sources.keys()].map(f => f.slice(f.lastIndexOf("/") + 1)).join(","));`;
    const r = spawnSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", probe], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "helper:x helper.ts,macro.ts");
  });

  it("loads what is on disk: an edited file and its importers again, after a failure too; `sources` names the text that runs", async () => {
    const { mkdtempDisposableSync, mkdirSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { loadNodeTypedMacro } = await import("../src/typed-macro.mjs");
    using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-macro-reload-"));
    const root = tmp.path;
    const put = (name, text) => { mkdirSync(dirname(join(root, name)), { recursive: true }); writeFileSync(join(root, name), text); };
    put("macro.ts", "import { mid } from './mid.ts';\nexport const loaded = {};\nexport function macro() { return [mid(), loaded]; }\n");
    put("mid.ts", "import { leaf } from './node_modules/leaf/leaf.ts';\nexport const mid = (): string => leaf;\n");
    put("node_modules/leaf/leaf.ts", "export const leaf: string = 'one';\n");
    const load = () => loadNodeTypedMacro(join(root, "macro.ts"));
    const digests = (m) => [...m.sources.values()].join();
    const one = await load(), again = await load();
    assert.equal(one.exports.macro()[0], "one");
    assert.equal(again.exports.macro()[1], one.exports.macro()[1], "nothing changed: the same module");
    put("node_modules/leaf/leaf.ts", "export const leaf: string = 'two';\n");
    const two = await load();
    assert.equal(two.exports.macro()[0], "two");
    assert.notEqual(digests(two), digests(one));
    put("mid.ts", "import { gone } from './gone.ts';\nexport const mid = (): string => gone;\n");
    await assert.rejects(load());
    put("gone.ts", "export const gone: string = 'back';\n");
    assert.equal((await load()).exports.macro()[0], "back");
    put("mid.ts", "import { leaf } from './node_modules/leaf/leaf.ts';\nexport const mid = (): string => leaf;\n");
    put("node_modules/leaf/leaf.ts", "export const leaf: string = 'one';\n");
    const back = await load();
    assert.equal(back.exports.macro()[0], "one");
    assert.equal(digests(back), digests(one), "the same text has the same digests");
  });
});
