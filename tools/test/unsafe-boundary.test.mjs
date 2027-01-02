// tools/gates/unsafe-boundary.mjs: a named module without forbid(unsafe_code) is an error;
// extern blocks, #[link] and libc:: outside lith-core are errors, the same words in comments and strings do not count, and nothing in lith-core counts.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { check, stripRust } from "../gates/unsafe-boundary.mjs";

function tree(files) {
  const root = mkdtempSync(join(tmpdir(), "unsafe-boundary-"));
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), t);
  }
  return root;
}

const OK_ROOTS = {
  "crates/lith-inspector/src/lib.rs": "#![forbid(unsafe_code)]\n",
  "crates/lith-dev-transport/src/lib.rs": "#![forbid(unsafe_code)]\n",
  "crates/lapis-edit/src/lib.rs": "#![forbid(unsafe_code)]\n",
  "crates/lith/src/lib.rs": "#![forbid(unsafe_code)]\n",
  "crates/lith-runtime/src/scheduler.rs": "#![forbid(unsafe_code)]\n",
  "crates/lith-runtime/src/reflect.rs": "#![forbid(unsafe_code)]\n",
  "crates/lith-runtime/src/entry.rs": "#![forbid(unsafe_code)]\n",
};

describe("tools/gates/unsafe-boundary.mjs", () => {
  it("rejects GUI in core and reverse dependencies in host", () => {
    const root = tree({
      ...OK_ROOTS,
      "crates/lith-core/src/lib.rs": 'extern "C" { fn lith_mac_open(); }',
      "crates/lith-core/Cargo.toml": 'lapis-host = { path = "../lapis-host" }',
      "crates/lapis-host/Cargo.toml": 'renderer = { package = "lapis-gpu" }',
    });
    try {
      const { problems } = check(root);
      assert.equal(problems.length, 3);
      assert.ok(problems.every((p) => /forbidden|allowed only/.test(p)));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("lith-core may call the runtime of Objective-C, and no framework of Apple", () => {
    const root = tree({
      ...OK_ROOTS,
      "crates/lith-core/src/objc.rs": "use objc2::ffi;\nuse objc2_app_kit::NSView;\n",
      "crates/lith-core/Cargo.toml": "[dependencies]\nobjc2 = \"0.6\"\nobjc2-app-kit = \"0.3\"\n",
      "crates/lith-io/src/net.rs": "use objc2::ffi;\n",
    });
    try {
      assert.deepEqual(check(root).problems.sort(), [
        "crates/lith-core/Cargo.toml: direct GUI dependencies and reverse dependencies are forbidden",
        "crates/lith-core/src/objc.rs:2: GUI is allowed only in crates/lapis-host",
        "crates/lith-io/src/net.rs:1: objc2 (FFI is allowed only in crates/lith-core or crates/lapis-host)",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("the crates of Windows belong into lith-core as well", () => {
    const root = tree({
      ...OK_ROOTS,
      "crates/lith-core/src/com.rs": "use windows_core::IUnknown;\n",
      "crates/lith-io/src/net.rs": "use windows_sys::core::GUID;\nfn f() { windows_core::IUnknown::from_raw(p); }\nuse windows_metadata::reader;\n",
    });
    try {
      assert.deepEqual(check(root).problems, [1, 2, 3].map(line => `crates/lith-io/src/net.rs:${line}: windows-sys (FFI is allowed only in crates/lith-core or crates/lapis-host)`));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("stripRust removes the content of comments, strings and raw strings, keeping line numbers", () => {
    const src = 'a // extern "C" {\n/* extern "C" { */ b\nlet s = r#"extern "C" {"#; let c = \'"\';\nextern "C" {\n';
    const out = stripRust(src);
    assert.equal(out.split("\n").length, src.split("\n").length);
    assert.equal((out.match(/extern\s+""\s*\{/g) ?? []).length, 1);
    assert.match(out.split("\n")[3], /extern ""/);
  });

  it("FFI outside lith-core and named modules without forbid are reported; lith-core does not count", () => {
    const root = tree({
      ...OK_ROOTS,
      "crates/lith-runtime/src/entry.rs": "// #![forbid(unsafe_code)]\n",
      "crates/lapis/src/ui/mod.rs": "#![forbid(unsafe_code)]\n",
      "crates/lapis/src/platform.rs": 'extern "C" {\n    fn f();\n}\n#[link(name = "x")]\nextern "C" {}\nfn g() { unsafe { libc::getpid() }; }\n',
      "crates/lapis-host/src/ffi.rs": 'extern "C" { fn lith_mac_open(); }',
      "crates/lith-core/src/ffi.rs": 'extern "C" { fn f(); }\nfn g() { unsafe { libc::getpid() }; }\n',
    });
    try {
      const { problems } = check(root);
      assert.deepEqual(problems, [
        "crates/lith-runtime/src/entry.rs: missing #![forbid(unsafe_code)] (a module named by the rule)",
        "crates/lapis/src/platform.rs:1: extern block (FFI is allowed only in crates/lith-core or crates/lapis-host)",
        "crates/lapis/src/platform.rs:4: #[link] (FFI is allowed only in crates/lith-core or crates/lapis-host)",
        "crates/lapis/src/platform.rs:5: extern block (FFI is allowed only in crates/lith-core or crates/lapis-host)",
        "crates/lapis/src/platform.rs:6: libc (FFI is allowed only in crates/lith-core or crates/lapis-host)",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("detects bare and multiline extern blocks and checks non-contract ABI declarations", () => {
    const root = tree({
      ...OK_ROOTS,
      "crates/lith-abi/src/entries.rs": 'extern "C" { pub static lithprog_info: ProgramInfo; }\nunsafe extern\n{ fn other(); }\nextern { fn more(); }',
    });
    try {
      assert.deepEqual(check(root).problems.map(p => p.split(": extern")[0]), [
        "crates/lith-abi/src/entries.rs:2", "crates/lith-abi/src/entries.rs:4",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("empty without violations; a crate outside the workspace (lapis) only gets a note", () => {
    const root = tree(OK_ROOTS);
    try {
      const r = check(root);
      assert.deepEqual(r.problems, []);
      assert.equal(r.notes.length, 1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
