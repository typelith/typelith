// tools/gates/rt-entries.mjs: every entry of entries.rs must have a production reference.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { abiEntries, impliesTest, managedName, rustProduction, scan } from "../gates/rt-entries.mjs";

describe("runtime entry reference gate", () => {
  it("entries of entries.rs and managed names", () => {
    const src = "abi_entries! {\n    LithrtAFn = fn lithrt_a_b(x: u32) -> ();\n    // LithrtCFn = fn lithrt_c(x: u32) -> ();\n    LithrtDFn = fn lithrt_d_e2(heap: *mut Heap) -> bool;\n}";
    assert.deepEqual(abiEntries(src), ["lithrt_a_b", "lithrt_d_e2"]);
    assert.equal(managedName("lithrt_value_same_value_zero"), "valueSameValueZero");
  });

  it("test code is not a reference: cfg(test) blocks and submodule files, comments", () => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "rt-entries-"));
    const dir = tmp.path;
    mkdirSync(join(dir, "src"));
    const lib = join(dir, "src", "lib.rs");
    writeFileSync(lib, [
      "// lithrt_in_comment()",
      "pub fn live() { unsafe { lithrt_live() } }",
      "#[cfg(test)]",
      "mod tests {",
      "    fn t() { unsafe { lithrt_test_only() } }",
      "}",
      "#[cfg(all(test, feature = \"api-tests\"))]",
      "#[path = \"other_tests.rs\"]",
      "mod other;",
      "#[cfg(test)]",
      "mod unit;",
      "#[cfg(test)]",
      "fn helper(",
      "    a: u32,",
      ") {",
      "    lithrt_test_only(a)",
      "}",
      "fn after() { lithrt_after() }",
    ].join("\n"));
    const testFiles = new Set();
    const body = rustProduction(lib, testFiles);
    assert.match(body, /lithrt_live/);
    assert.match(body, /lithrt_after/);
    assert.doesNotMatch(body, /lithrt_test_only|lithrt_in_comment/);
    assert.ok(testFiles.has(join(dir, "src", "other_tests.rs")));
    assert.ok(testFiles.has(join(dir, "src", "unit.rs")));
  });

  it("cfg predicates: only what implies test is test code; not(test) is production code", () => {
    const yes = ["test", "all(test, feature = \"x\")", "all(feature = \"x\", test)", "any(test, test)", "any(all(test, unix), test)",
      "not(not(test))", "all(unix, any(test, all(test, windows)))"];
    const no = ["not(test)", "all(not(test), feature = \"x\")", "any(test, unix)", "any(test, not(test))", "feature = \"test\"",
      "all(unix, windows)", "any()", "debug_assertions", "all(not(test), test_util)", "not(all(test, unix))", "any(not(test), test)"];
    for (const p of yes) assert.equal(impliesTest(p), true, p);
    for (const p of no) assert.equal(impliesTest(p), false, p);
  });

  it("cfg(not(test)) blocks and submodule files count as production code; every form of test predicate counts as test", () => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "rt-entries-"));
    const dir = tmp.path;
    mkdirSync(join(dir, "src"));
    const lib = join(dir, "src", "lib.rs");
    writeFileSync(lib, [
      "#[cfg(not(test))]",
      "mod real_only { fn f() { lithrt_not_test_block() } }",
      "#[cfg(not(test))]",
      "mod real_file;",
      "#[cfg(not(test))]",
      "fn prod_fn() { lithrt_not_test_fn() }",
      "#[cfg(all(not(test), feature = \"x\"))]",
      "fn prod2() { lithrt_all_not_test() }",
      "#[cfg(any(test, unix))]",
      "fn unix_or_test() { lithrt_any_test_unix() }",
      "#[cfg(feature = \"test\")]",
      "fn feat() { lithrt_feature_named_test() }",
      "#[cfg(any(test, all(test, unix)))]",
      "mod t_any { fn f() { lithrt_any_test_only() } }",
      "#[cfg(all(unix,",
      "    test))]",
      "mod t_multiline { fn f() { lithrt_multiline_test_only() } }",
      "#[cfg(not(not(test)))]",
      "fn dbl() { lithrt_not_not_test() }",
      "fn after() { lithrt_after() }",
    ].join("\n"));
    const testFiles = new Set();
    const body = rustProduction(lib, testFiles);
    for (const n of ["not_test_block", "not_test_fn", "all_not_test", "any_test_unix", "feature_named_test", "after"]) assert.match(body, new RegExp(`lithrt_${n}`), n);
    for (const n of ["any_test_only", "multiline_test_only", "not_not_test"]) assert.doesNotMatch(body, new RegExp(`lithrt_${n}`), n);
    assert.equal(testFiles.has(join(dir, "src", "real_file.rs")), false);
    const inner = join(dir, "src", "inner.rs");
    writeFileSync(inner, "#![cfg(test)]\nfn f() { lithrt_inner_test_file() }\n");
    assert.doesNotMatch(rustProduction(inner, new Set()), /lithrt_inner_test_file/);
    const innerProd = join(dir, "src", "inner2.rs");
    writeFileSync(innerProd, "#![cfg(not(test))]\nfn f() { lithrt_inner_prod_file() }\n");
    assert.match(rustProduction(innerProd, new Set()), /lithrt_inner_prod_file/);
  });

  it("every entry in the repository is referenced", () => {
    const dead = scan().filter((r) => r.compiler === 0 && r.std === 0 && r.rust <= 0).map((r) => r.symbol);
    assert.deepEqual(dead, []);
  });
});
