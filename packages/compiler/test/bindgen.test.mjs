// The `lith bindgen` core — the declaration IR's refusals, the whitelist reachable closure (and the
// native requirements it collects), the emitted module's shape (main-thread / async promotion to Promise<T>, the execBatch
// class), the `lith bindgen ir` command (runtime files, lith-native.json merge), a stock tsc type-check of the output, and
// the generated module against a hand-written native side (tests/bindgen/loopback.ts) built and run by lith, dev and release.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { IrError, parseIr } from "../src/bindgen/ir.ts";
import { reachable } from "../src/bindgen/closure.ts";
import { emitTs, RUNTIME_FILES, vendoredRuntime } from "../src/bindgen/emit-ts.ts";
import { nativeManifest } from "../src/bindgen/cli.ts";
// @requires-archives
import { runLith } from "./support/lith.mjs";

const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const FIXTURE = join(LITH, "tests/bindgen");
const DEMO = JSON.parse(readFileSync(join(FIXTURE, "demo.json"), "utf8"));
const ROOTS = ["Store", "version", "now"];

const doc = (decls) => ({ version: 1, platform: "test", module: "m", decls });
const struct = (name, fields) => ({ kind: "struct", name, fields: fields.map(([n, type]) => ({ name: n, type })) });

test("the IR refuses what the wire cannot carry unambiguously", () => {
  const refused = [
    [doc([struct("S", [["x", { opt: { opt: "u8" } }]])]), /optional of an optional/],
    [doc([struct("S", [["x", { ref: "Nope" }]])]), /unknown type "Nope"/],
    [doc([struct("E", []), struct("S", [["x", { array: { ref: "E" } }]])]), /array of zero-size elements/],
    [doc([struct("S", [["x", { ref: "S" }]])]), /contains itself/],
    [doc([struct("S", [["x", { callback: {} }]])]), /callback is a parameter only/],
    [doc([struct("S", [["x", { map: ["f64", "u8"] }]])]), /map key/],
    [doc([struct("S", [["x", "void"]])]), /void is a result type only/],
    [doc([struct("Promise", [])]), /reserved word/],
    [doc([struct("PlatformError", [])]), /reserved/],
    [doc([struct("MBatch", [])]), /reserved/],
    [doc([struct("S", []), struct("S", [])]), /declared twice/],
    [doc([{ kind: "function", name: "f", params: [{ name: "default", type: "u8" }] }]), /reserved word/],
    [doc([{ kind: "function", name: "f", thread: "ui" }]), /"any" or "main"/],
    [doc([{ kind: "function", name: "f", params: [{ name: "cb", type: { callback: { mode: "later" } } }] }]), /mode/],
    [doc([{ kind: "class", name: "C", methods: [{ name: "close" }] }]), /Lease's own/],
    [doc([{ kind: "enum", name: "E", cases: [] }]), /without cases/],
    [doc([{ kind: "enum", name: "E", cases: [{ name: "A", fields: [{ name: "kind", type: "u8" }] }] }]), /discriminant/],
    [doc([struct("S", [["x", "u8"]])].concat([{ kind: "struct", name: "T", fields: [], extra: 1 }])), /unknown key "extra"/],
    [{ ...doc([]), version: 2 }, /version/],
    [doc([{ kind: "class", name: "C", extends: "S" }, struct("S", [])]), /C extends: "S" is not a class/],
    [doc([{ kind: "class", name: "C", extends: "C" }]), /its own base class/],
    [doc([{ kind: "class", name: "A", extends: "B" }, { kind: "class", name: "B", extends: "A" }]), /its own base class/],
    [doc([{ kind: "class", name: "C", extends: "Nope" }]), /"Nope" is not a class/],
    [doc([{ kind: "class", name: "C", methods: [{ name: "transport" }] }]), /Lease's own/],
    [doc([{ kind: "enum", name: "E", cases: [{ name: "a", fields: [{ name: "x", type: { ref: "E" } }] }] }]), /contains itself/],
  ];
  for (const [d, re] of refused) assert.throws(() => parseIr(d), (e) => e instanceof IrError && re.test(e.message), JSON.stringify(d));
  // a recursive struct through an optional or a container has finite values
  parseIr(doc([struct("T", [["next", { opt: { ref: "T" } }], ["kids", { array: { ref: "T" } }]])]));
  // and so has a recursive enum with a case that ends
  parseIr(doc([{ kind: "enum", name: "Tree", cases: [{ name: "node", fields: [{ name: "left", type: { ref: "Tree" } }] }, { name: "leaf" }] }]));
});

test("only the roots' reachable closure is projected, with its native requirements", () => {
  const ir = parseIr(DEMO);
  const c = reachable(ir, ROOTS);
  assert.deepEqual(c.decls.map((d) => d.name), ["Item", "Change", "Tree", "Store", "version", "now"]);
  assert.deepEqual(c.requires, { frameworks: ["Foundation", "UIKit"], infoPlist: ["NSUserTrackingUsageDescription"] });
  assert.deepEqual(reachable(ir, ["Camera"]).requires, { frameworks: ["AVFoundation"] });
  assert.deepEqual(reachable(ir, ["Item"]).decls.map((d) => d.name), ["Item"]);
  assert.throws(() => reachable(ir, ["Stor"]), /root "Stor" is not declared/);
  assert.throws(() => reachable(ir, []), /no roots/);
});

test("main-thread and async natives are Promise<T>; the batch class has one operation per reachable call", () => {
  const ir = parseIr(DEMO);
  const src = emitTs(reachable(ir, ROOTS), ROOTS);
  assert.equal(emitTs(reachable(parseIr(DEMO), [...ROOTS].reverse()), ROOTS), src, "deterministic, independent of root order");
  assert.match(src, /^  async byTag\(\): Promise<ReadonlyMap<string, ReadonlyArray<Item \| undefined>>> \{$/m);
  assert.match(src, /^  async lock\(reason: string\): Promise<void> \{$/m);
  assert.match(src, /^  get\(id: bigint\): Item \| undefined \{$/m);
  assert.match(src, /^  static open\(path: string\): Store \{$/m);
  assert.match(src, /^export async function now\(\): Promise<bigint> \{$/m);
  assert.match(src, /^export function version\(\): string \{$/m);
  assert.match(src, /\$binding\.callAsync\("demo:Store\.byTag", \$w, .*, true\);$/m);
  assert.match(src, /\$binding\.callAsync\("demo:Store\.lock", \$w, \$readVoid, false\);$/m);
  assert.match(src, /^  watch\(listener: \(\(change: Change\) => boolean \| Promise<boolean>\)\): number \{$/m);
  assert.match(src, /^export class Store extends \$Handle \{\n  constructor\(handle: bigint\) \{ super\(\$transport\(\), handle, true\); \}$/m);
  assert.match(src, /^  Store_merge\(\$self: Store \| \$BatchSlot<Store>, other: Store \| \$BatchSlot<Store>\): \$BatchSlot<number> \{$/m);
  assert.match(src, /^export class DemoBatch extends \$BindingBatch \{$/m);
  // the count bound of Tree's children: label (8) + children (8) + next (1)
  assert.match(src, /\$b\.readArr\(\$r, 17, \$read_Tree\)/);
  assert.doesNotMatch(src, /Camera|Unreached/);
  const clash = parseIr(doc([{ kind: "function", name: "run" }]));
  assert.throws(() => emitTs(reachable(clash, ["run"]), ["run"]), /batch operation name "run"/);
});

test("a base class comes before its subclasses, and a class is released on the main thread when it or a base asks for it", async () => {
  const method = (name, thread) => ({ name, ...(thread ? { thread } : {}) });
  const decls = [
    { kind: "class", name: "Leaf", extends: "Middle", methods: [method("draw", "main")] },
    { kind: "class", name: "Middle", extends: "Base" },
    { kind: "class", name: "Base" },
    { kind: "class", name: "Under", extends: "Top" },
    { kind: "class", name: "Top", methods: [method("show", "main")] },
  ];
  using tmp = mkdtempDisposableSync(join(LITH, "lith-bindgen-extends-"));
  const root = tmp.path;
  const { lith, messages } = host();
  writeFileSync(join(root, "ir.json"), JSON.stringify(doc(decls)));
  assert.equal(await lith(["bindgen", "ir", join(root, "ir.json"), "--roots", "Leaf,Under", "-o", join(root, "gen")]), 0, messages.join(""));
  const names = [...readFileSync(join(root, "gen", "test.gen.ts"), "utf8").matchAll(/^export class (\w+) extends/gm)].map((m) => m[1]);
  assert.deepEqual(names.slice(0, 5), ["Base", "Middle", "Leaf", "Top", "Under"]);
  writeFileSync(join(root, "main.ts"), `import * as m from "./gen/test.gen.js";
      const released: string[] = [];
      m.installTransport({ release: (handle: bigint, main: boolean) => { released.push(handle + ":" + main); return Promise.resolve(); } } as never);
      for (const lease of [new m.Base(1n), new m.Middle(2n), new m.Leaf(3n), new m.Top(4n), new m.Under(5n)]) await lease.close();
      console.log(released.join(" "));`);
  const r = spawnSync(process.execPath, ["--no-warnings", "--import", join(LITH, "packages/host-node/src/ts-loader.mjs"), join(root, "main.ts")], { encoding: "utf8" });
  assert.equal(r.stdout.trim(), "1:false 2:false 3:true 4:true 5:true", r.stderr);
});

test("lith-native.json keeps the other modules' entries, sorted", () => {
  const one = nativeManifest(undefined, "ios.gen.ts", { platform: "ios", module: "m", requires: { frameworks: ["UIKit"] } });
  const two = JSON.parse(nativeManifest(one, "android.gen.ts", { platform: "android", module: "m", requires: {} }));
  assert.deepEqual(Object.keys(two.modules), ["android.gen.ts", "ios.gen.ts"]);
  assert.deepEqual(two.modules["ios.gen.ts"].requires, { frameworks: ["UIKit"] });
  assert.throws(() => nativeManifest('{"modules": 1}', "x.gen.ts", { platform: "x", module: "m", requires: {} }), /not a version 1 manifest/);
  assert.throws(() => nativeManifest('{"version": 1, "modules": [{"platform": "x"}]}', "x.gen.ts", { platform: "x", module: "m", requires: {} }), /not a version 1 manifest/,
    "an array of modules is not the keyed map (it would merge as \"0\", \"1\", …)");
});

// `lith`; `messages` collects what it prints.
function host() {
  const messages = [];
  const lith = async (args) => {
    const { code, output } = await runLith(args);
    messages.push(output);
    return code;
  };
  return { lith, messages };
}

/** `lith bindgen ir demo.json` into `<root>/gen`, next to copies of the fixture program. */
async function generate(root) {
  const { lith, messages } = host();
  const code = await lith(["bindgen", "ir", join(FIXTURE, "demo.json"), "--roots", ROOTS.join(","), "-o", join(root, "gen")]);
  assert.equal(code, 0, messages.join(""));
  for (const f of ["main.ts", "loopback.ts"]) cpSync(join(FIXTURE, f), join(root, f));
}

test("lith bindgen ir writes the module, the runtime files and lith-native.json", async () => {
  using tmp = mkdtempDisposableSync(join(LITH, "lith-bindgen-cli-"));
  const root = tmp.path;
  await generate(root);
  const gen = join(root, "gen");
  const src = readFileSync(join(gen, "loopback.gen.ts"), "utf8");
  assert.equal(src, emitTs(reachable(parseIr(DEMO), ROOTS), ROOTS));
  for (const f of RUNTIME_FILES) assert.equal(readFileSync(join(gen, "runtime", f), "utf8"), vendoredRuntime(readFileSync(join(LITH, "packages/compiler/src/bindgen", f), "utf8")));
  assert.deepEqual(JSON.parse(readFileSync(join(gen, "lith-native.json"), "utf8")), {
    version: 1,
    modules: { "loopback.gen.ts": { platform: "loopback", module: "demo", requires: { frameworks: ["Foundation", "UIKit"], infoPlist: ["NSUserTrackingUsageDescription"] } } },
  });
  const { lith, messages } = host();
  const shared = join(root, "pkg", "src", "gen");
  const args = ["bindgen", "ir", join(FIXTURE, "demo.json"), "--roots", "Camera", "-o", shared];
  mkdirSync(join(root, "pkg"));
  writeFileSync(join(root, "pkg", "package.json"), JSON.stringify({ dependencies: { "@typelith/bindgen-runtime": "workspace:*" } }));
  assert.equal(await lith(args), 0, messages.join(""));
  assert.match(readFileSync(join(shared, "loopback.gen.ts"), "utf8"), /BindingModule as \$BindingModule/);
  assert.equal(existsSync(join(shared, "runtime")), false);
  // however deep the output is, the nearest package.json decides
  const deep = join(root, "pkg", "src", "a", "b", "c", "gen");
  assert.equal(await lith(["bindgen", "ir", join(FIXTURE, "demo.json"), "--roots", "Camera", "-o", deep]), 0, messages.join(""));
  assert.equal(existsSync(join(deep, "runtime")), false);
  assert.equal(await lith([...args, "--vendor-runtime"]), 0, messages.join(""));
  for (const f of RUNTIME_FILES) assert.ok(existsSync(join(shared, "runtime", f)));
  assert.equal(await lith(["bindgen", "ir", join(FIXTURE, "demo.json"), "--roots", "Camera", "-o", gen, "--name", "camera.gen.ts"]), 0, messages.join(""));
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(gen, "lith-native.json"), "utf8")).modules), ["camera.gen.ts", "loopback.gen.ts"]);
  // --kind declares what the module needs from the foreground: it lands on that module's row only
  assert.equal(await lith(["bindgen", "ir", join(FIXTURE, "demo.json"), "--roots", "Camera", "-o", gen, "--name", "camera.gen.ts", "--kind", "ui"]), 0, messages.join(""));
  const rows = JSON.parse(readFileSync(join(gen, "lith-native.json"), "utf8")).modules;
  assert.equal(rows["camera.gen.ts"].kind, "ui");
  assert.equal("kind" in rows["loopback.gen.ts"], false);
  messages.length = 0;
  assert.equal(await lith(["bindgen", "ir", join(FIXTURE, "demo.json"), "--roots", "Camera", "-o", gen, "--kind", "window"]), 2);
  assert.match(messages.join(""), /--kind must be one of foreground, ui, gpu: window/);
  messages.length = 0;
  assert.equal(await lith(["bindgen", "ir", join(FIXTURE, "demo.json"), "-o", gen]), 2);
  assert.match(messages.join(""), /missing --roots/);
  assert.equal(await lith(["bindgen", "swift", "x"]), 2);
  messages.length = 0;
  assert.equal(await lith(["bindgen", "ir", join(FIXTURE, "demo.json"), "--roots", "Nope", "-o", gen]), 1);
  assert.match(messages.join(""), /root "Nope" is not declared/);
  assert.equal(existsSync(join(gen, "test.gen.ts")), false);
});

test("the generated module and its native side type-check under a stock tsc with the lith checker options", async () => {
  using tmp = mkdtempDisposableSync(join(LITH, "lith-bindgen-tsc-"));
  const root = tmp.path;
  await generate(root);
  const base = JSON.parse(readFileSync(join(LITH, "packages/tsconfig/tsconfig.json"), "utf8").replace(/^\s*\/\/.*$/gm, "")).compilerOptions;
  writeFileSync(join(root, "tsconfig.json"), JSON.stringify({
    compilerOptions: { ...base, noEmit: true, target: "esnext", module: "esnext", moduleResolution: "bundler", lib: ["esnext", "dom"], types: [] },
    files: ["main.ts"],
  }));
  const tsc = spawnSync(process.execPath, [join(LITH, "node_modules/typescript7/bin/tsc"), "-p", join(root, "tsconfig.json")], { encoding: "utf8" });
  assert.equal(tsc.status, 0, tsc.stdout + tsc.stderr);
});

const EXPECTED = `version loopback 1
now -42n main hops 1
watch 1
ids 1n 2n
get kiwi 12 fruit fuzzy
missing undefined
remove true false
seen added 1 apple, added 2 kiwi, removed 1
notes async added 1 -> true, async added 2 -> true, async removed 1 -> false
tag fruit kiwi,-
reverse 250,3,2,1
depth 3
too deep bincode: nesting deeper than 64
locked
lock PERMISSION_DENIED the user said no
batch 1n 1 loopback 1 transitions 1 main hops 3
batch byTag fruit
again INTERNAL DemoBatch: the batch already ran
batch PERMISSION_DENIED the user said no
slot INTERNAL the batch has not run
scoped 102n
released 102
closed INTERNAL the native object is closed
released 102,101,100
`;

for (const mode of ["dev", "release"]) {
  test(`the generated module runs against its native side under lith (${mode})`, async () => {
    using tmp = mkdtempDisposableSync(join(LITH, "lith-bindgen-run-"));
    const root = tmp.path;
    await generate(root);
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "bindgen-test", type: "module" }));
    const project = join(root, "tsconfig.json");
    writeFileSync(project, JSON.stringify({
      extends: join(LITH, "packages/tsconfig/tsconfig.json"),
      compilerOptions: { lib: ["esnext", "lith.web", "lith"] }, files: ["main.ts"],
    }));
    const { lith, messages } = host();
    const exe = join(root, "demo");
    assert.equal(await lith(["build", "--project", project, `--${mode}`, "-o", exe, "--jobs", "4"]), 0, messages.join(""));
    const run = spawnSync(exe, [], { encoding: "utf8", timeout: 20000 });
    assert.equal(run.status, 0, `${run.error ?? ""}\n${run.stderr}`);
    assert.equal(run.stdout, EXPECTED);
  });
}
