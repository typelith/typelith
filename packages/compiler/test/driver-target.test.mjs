import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { DEFAULT_LIB_FILES } from "../src/fe/index.ts";
import { openChecker } from "../../../tools/lib/checker.mjs";
import { archiveManifest, shardIndex } from "../src/driver/toolchain/archive.ts";
import { targetDescription } from "../src/driver/toolchain/toolchain.ts";
import { mobileTarget } from "../src/driver/packaging/mobile.ts";
import { manifestFromRows } from "../src/driver/project/prefix.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const source = path => readFileSync(join(root, "crates", path), "utf8");
const abi = JSON.parse(source("lith-abi/abi.gen.json"));
const runtime = triple => ({ k: "runtime", triple, abi, layout: { layoutHash: abi.layoutHash, layoutSymbol: "probe" } });
const feature = name => ({ k: "feature", name });
const tools = name => [process.env.LITH_LLVM, "/opt/homebrew/opt/llvm@23/bin"]
  .filter(Boolean).map(dir => join(dir, name)).find(file => existsSync(file)) ?? name;

test("COFF manifest writer through the LLVM assembler, librarian and driver reader", t => {
  const dir = mkdtempSync(join(tmpdir(), "lith-coff-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const writer = join(dir, "writer");
  const input = source("lith-abi/manifest_asm.rs") +
    'fn main() { print!("{}", sections(&std::env::args().nth(1).unwrap()).2); }';
  execFileSync("rustc", ["-", "-o", writer], { cwd: root, input });
  for (const triple of ["x86_64-pc-windows-msvc", "aarch64-pc-windows-msvc"]) {
    const target = targetDescription(triple, "inspect");
    assert.equal(target.format, "coff");
    const rows = [feature("rt"), { k: "abi", name: "win", v: 42 }];
    const asm = rows.map(r => execFileSync(writer, [JSON.stringify(JSON.stringify(r) + "\n").slice(1, -1)],
      { encoding: "utf8" })).join("\n");
    const obj = join(dir, triple + ".obj");
    execFileSync(tools("clang"), ["-target", triple, "-c", "-x", "assembler", "-o", obj, "-"], { input: asm });
    const lib = obj + ".lib";
    execFileSync(tools("llvm-ar"), ["rcs", lib, obj]);
    const actual = archiveManifest(readFileSync(lib), lib);
    assert.deepEqual(actual, rows.slice().reverse());
    const manifest = manifestFromRows([runtime(triple), ...actual], lib);
    assert.equal(manifest.abis.get("win"), 42);
    // Windows supports both ffi and hot shards.
    const full = manifestFromRows([runtime(triple), feature("ffi"), feature("hot")], lib);
    assert.equal(full.hot, true);
  }
});

// Ask the pinned Rust compiler to expand the actual gates. No target std,
// SDK, linker or emulated debug_assertions required.
function gate(path, item) {
  const lines = source(path).split("\n");
  const index = lines.findIndex(line => line.includes(item));
  assert.ok(index > 0, item);
  let i = index - 1;
  while (lines[i].trim().startsWith("#[allow(")) i--;
  const cfg = lines[i].trim();
  assert.match(cfg, /^#\[cfg\(.+\)\]$/, item);
  return cfg;
}
test("optimized plain, hot and inspect gates agree with the driver on device and simulator", () => {
  const core = "lith-core/src/lib.rs", rt = "lith-runtime/src/lib.rs", api = "lith/src/lib.rs";
  const inspector = "lith-runtime/src/inspector/mod.rs";
  const gates = {
    jit: gate(core, "pub mod jit_exec;"),
    receiver: gate(rt, "mod hot_receiver;"),
    hot: gate(api, '"name":"hot"'),
    inspect: gate(rt, '"name":"inspect"'),
    engine: gate(rt, "mod inspector;"),
    arena: gate(rt, "mod inspector;") + "\n" + gate(inspector, "arena: Option<"),
    eval: gate(rt, "mod inspector;") + "\n" + gate(inspector, "mod jit;"),
    ffi: gate(api, '"name":"ffi"'),
    kernel: gate("lith-core/src/kernel/mod.rs", "pub mod ffi;"),
    exports: gate("lith-core/src/kernel/mod.rs", "mod ffi_exports;"),
    scope: gate("lith-core/src/kernel/mod.rs", "mod ffi_scope;"),
  };
  const input = "#![feature(no_core)]\n#![no_core]\n" +
    Object.entries(gates).map(([name, cfg]) => cfg + "\nstruct " + name + ";").join("\n");
  assert.match(source("../Cargo.toml"), /\[profile\.lith\]\s*inherits = "release"/);
  assert.match(source("lith/Cargo.toml"), /inspect = \["hot", "lith-runtime\/inspect"/);
  assert.match(source("lith-runtime/Cargo.toml"), /inspect = \[.*"lith-core\/hot"/);
  for (const triple of ["aarch64-apple-ios", "aarch64-apple-ios-sim", "aarch64-pc-windows-msvc", "x86_64-unknown-linux-gnu"]) {
    for (const flavor of ["plain", "hot", "inspect"]) {
      const target = targetDescription(triple, flavor);
      if (target.os === "ios") {
        assert.equal(target.simulator, triple.endsWith("-sim"));
        assert.deepEqual(targetDescription(mobileTarget(triple).triple, flavor), target);
      }
      const features = ["ffi", ...flavor === "plain" ? [] : ["hot"], ...flavor === "inspect" ? ["inspect"] : []];
      const expanded = execFileSync("rustc", ["--target", triple, "-O", "-Zunpretty=expanded",
        ...features.flatMap(f => ["--cfg", 'feature="' + f + '"']), "-"], { cwd: root, input, encoding: "utf8" });
      const { hot, inspect } = target;
      const expected = { hot, inspect, engine: inspect, jit: hot, receiver: hot, arena: inspect && hot, eval: inspect && hot,
        ffi: true, kernel: true, exports: true, scope: true };
      for (const [key, value] of Object.entries(expected))
        assert.equal(expanded.includes("struct " + key + ";"), value, [triple, flavor, key].join(" "));
      const rows = [runtime(triple), ...["hot", "inspect", "ffi"].filter(k => expected[k]).map(feature)];
      const manifest = manifestFromRows(rows, triple);
      assert.equal(manifest.hot, hot);
      assert.equal(manifest.inspect, inspect);
      const core = { always: true, path: "shards/core.a", provides: ["lith:ffi"] };
      const variant = { replace: {}, add: [] };
      const index = JSON.stringify({ schemaVersion: 1, target: triple, abiSummaryFile: "abi-manifest.json",
        flavors: { hot: variant, inspect: variant, plain: variant },
        shards: { core, vendor: { always: true, path: "shards/vendor.a" } } });
      const summary = JSON.stringify(rows.map(r => ({ ...r, shard: "core" })));
      assert.equal(shardIndex("/", triple, index, summary, flavor).flavor, flavor);
      const wrong = inspect ? "plain" : "inspect";
      assert.throws(() => shardIndex("/", triple, index, summary, wrong), /shard capabilities/);
    }
  }
});

test("the real frontend derives exactly the target conditions before resolving imports", async () => {
  for (const [triple, ...conditions] of [["x86_64-pc-windows-msvc", "lith-windows"], ["aarch64-unknown-linux-gnu", "lith-linux"],
    ["aarch64-linux-android", "lith-android"], ["aarch64-apple-darwin", "lith-macos", "lith-darwin"],
    ["aarch64-apple-ios", "lith-ios", "lith-darwin"], ["aarch64-apple-ios-sim", "lith-ios", "lith-darwin"]]) {
    const { os } = targetDescription(triple);
    const client = openChecker(root, { targetOs: os });
    try {
      const config = await client.projectConfig({ libDir: join(root, "packages/std/lib"), defaultLibs: DEFAULT_LIB_FILES });
      // No tsconfig.json here: the options stay absent and the target's conditions travel beside them,
      // after the base "lith" condition.
      assert.equal(config.options, undefined, triple);
      assert.deepEqual(config.conditions, ["lith", ...conditions], triple);
    } finally {
      await client.close();
    }
  }
});
