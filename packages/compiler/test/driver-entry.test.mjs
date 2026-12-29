import assert from "node:assert/strict";
import { test } from "node:test";
import { exportMapText, linkArgs } from "../src/driver/toolchain/link.ts";
import { programKey } from "../src/driver/cache/program.ts";

test("library is linked without a process entry and only exposes the embedding ABI", () => {
  const tc = { systemLibs: [], allocator: "alloc.o", liblith: "liblith.a" };
  const flags = (platform, form) => linkArgs(tc, ["prog_root.o"], "app", [], platform, form);
  for (const os of ["darwin", "ios"]) {
    assert.deepEqual(flags(os), flags(os, "binary"));
    assert.ok(!flags(os).includes("-dynamiclib"));
    assert.ok(flags(os, "library").includes("-dynamiclib"));
    assert.ok(flags(os, "library").includes("-Wl,-exported_symbol,_lith_ts_main"));
  }
  assert.ok(flags("linux", "library").includes("-shared"));
});

test("entry form partitions whole-program cache keys even with identical sources", () => {
  const key = (form) => programKey("cmd", { tir: "tir", hir: "hir", obj: "obj" }, "archive",
    { triple: "arm64-apple-ios17.0", cpu: "", features: "" }, ["app.ts"], form);
  assert.notEqual(key("binary"), key("library"));
});

import { emitProgramEntry } from "../src/emit/runtime/m5-program-units.ts";
import { UnitBuilder } from "../src/emit/ir/m5-unit.ts";
import { checkoutRtBindings } from "./support/rt-table.mjs";

test("only binaries launch a host, both register the dev idle hook immediately before runtime entry", () => {
  const entry = (form, hot) => {
    const unit = new UnitBuilder("prog_root", checkoutRtBindings(), { hot });
    emitProgramEntry(unit, form);
    return unit.finish("").llText;
  };
  for (const hot of [false, true]) {
    const binary = entry("binary", hot);
    assert.equal(binary, entry(undefined, hot));
    assert.match(binary, /define i32 @main\(i32 %argc, ptr %argv\) \{\nentry:\n  %code = call i32 @"lith_host_main"\(i32 %argc, ptr %argv, ptr @lith_ts_main\)\n  ret i32 %code\n\}/);
    const library = entry("library", hot);
    assert.doesNotMatch(library, /@main\(|lith_host_main/);
    assert.match(library, /call void @lithrt_isolate_reference_release\(ptr %reference\)/);
    assert.match(library, /call i32 @lithrt_main\(i32 %argc, ptr %argv, ptr @lith_embedded_ready, ptr null\)/);
    for (const text of [binary, library]) {
      assert.match(text, /define i32 @lith_ts_main\(i32 %argc, ptr %argv\)/);
      assert.equal(/call void @lithrt_set_idle_hook.*\n  %code = call i32 @lithrt_main/.test(text), hot);
    }
  }
});

test("Darwin library extracts only this platform's declared provider exports", () => {
  const tc = { systemLibs: [], allocator: "alloc.o", liblith: "liblith.a" };
  const rows = [{ os: "macos", export: "attach_desktop" }, { os: "ios", export: "attach_mobile" }];
  const args = linkArgs(tc, [], "app", rows, "ios", "library");
  assert.ok(args.includes("-Wl,-u,_attach_mobile"));
  assert.ok(args.includes("-Wl,-exported_symbol,_attach_mobile"));
  assert.ok(!args.join(" ").includes("attach_desktop"));
});

test("ELF library exports lith_ts_main plus this platform's declared exports (Android JNI_OnLoad)", () => {
  const tc = { systemLibs: [], allocator: "alloc.o", liblith: "liblith.a" };
  const rows = [{ os: "android", export: "JNI_OnLoad" }, { os: "ios", export: "attach_mobile" }, { os: "android", export: "JNI_OnLoad" }, { os: "android", lib: "log" }];
  assert.equal(exportMapText(rows, "android"), "{ global: lith_ts_main; JNI_OnLoad; local: *; };\n");
  assert.equal(exportMapText(rows, "linux"), "{ global: lith_ts_main; local: *; };\n");
  const android = linkArgs(tc, [], "app.so", rows, "android", "library");
  assert.ok(android.includes("-shared") && android.includes("-Wl,-u,JNI_OnLoad"));
  assert.equal(android.filter(a => a.includes("JNI_OnLoad")).length, 1);
  assert.ok(!android.join(" ").includes("attach_mobile"));
  // a binary, and Linux libraries, are unchanged
  assert.ok(!linkArgs(tc, [], "app", rows, "android").join(" ").includes("JNI_OnLoad"));
  assert.ok(!linkArgs(tc, [], "app.so", rows, "linux", "library").some(a => a.startsWith("-Wl,-u,")));
  assert.throws(() => exportMapText([{ os: "android", export: "bad name" }], "android"), /illegal C export name/);
});

test("a package.json that does not parse is named", async () => {
  const { inferEntry } = await import("../src/driver/project/entry-project.ts");
  assert.throws(() => inferEntry({ cwd: () => "/w/app", join: (...p) => p.join("/"), frontendFs: { readFileUtf8: () => "{,}" } }), /\/w\/app\/package\.json: /);
});
