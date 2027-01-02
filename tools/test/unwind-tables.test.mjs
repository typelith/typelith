// The packer links exception tables to their functions in the object files (driver/toolchain/unwind-tables.ts). A wrong link shows only when something
// unwinds, so this is a small archive of two crates and C code, built as the runtime is, whose panics have to arrive after the linker took what is dead.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { trimArchive } from "../build/liblith-cas.mjs";
import { linkUnwindTables } from "../../packages/compiler/src/driver/toolchain/unwind-tables.ts";

const DEEP = `
pub struct Guard(pub &'static str);
impl Drop for Guard { fn drop(&mut self) { println!("left {}", self.0); } }
pub struct Bomb(pub bool);
impl Drop for Bomb { fn drop(&mut self) { let _g = Guard("bomb"); if self.0 { panic!("in a destructor"); } } }
#[inline(never)] pub fn boom(n: u32) -> u32 { let _g = Guard("boom"); if n > 2 { panic!("boom {n}"); } n + 1 }
#[inline(never)] pub fn through(f: &dyn Fn(u32) -> u32, n: u32) -> u32 { let _g = Guard("through"); f(n) + 1 }
`;
const DEAD = Array.from({ length: 40 }, (_, i) => `
#[unsafe(no_mangle)] pub extern "C-unwind" fn dead_${i}(n: u32) -> u32 { let _g = Guard("dead ${i}"); boom(n + ${i}) + through(&|x| x * ${i + 3}, n) }`).join("");
const TOP = `
use deep::{boom, through, Bomb, Guard};
use std::{panic::{catch_unwind, resume_unwind, AssertUnwindSafe}, sync::Once, thread};
unsafe extern "C-unwind" { fn c_calls(f: extern "C-unwind" fn(u32) -> u32, n: u32) -> u32; }
extern "C-unwind" fn back(n: u32) -> u32 { boom(n) }
fn tell(what: &str, r: thread::Result<u32>) {
    match r { Ok(n) => println!("{what}: {n}"), Err(e) => println!("{what}: caught {}", e.downcast_ref::<String>().cloned().unwrap_or_else(|| e.downcast_ref::<&str>().unwrap().to_string())) }
}
#[unsafe(no_mangle)] pub extern "C" fn probe(n: u32) {
    std::panic::set_hook(Box::new(|_| {}));
    tell("across crates", catch_unwind(|| boom(n)));
    tell("closure", catch_unwind(|| through(&|x| boom(x), n)));
    tell("destructor", catch_unwind(|| { let _b = Bomb(n > 2); let _g = Guard("scope"); 1 }));
    tell("thread", thread::spawn(move || through(&|x| boom(x), n)).join());
    tell("again", catch_unwind(|| match catch_unwind(|| boom(n)) { Ok(n) => n, Err(e) => { let _g = Guard("handler"); resume_unwind(e) } }));
    // SAFETY: \`c_calls\` calls what it is given, with the number, and unwinds.
    tell("C", catch_unwind(|| unsafe { c_calls(back, n) }));
    let once = Once::new();
    tell("std", catch_unwind(AssertUnwindSafe(|| { once.call_once(|| { boom(n); }); 1 })));
    println!("poisoned: {}", catch_unwind(AssertUnwindSafe(|| once.call_once(|| {}))).is_err());
}
#[unsafe(no_mangle)] pub extern "C" fn twice() { let _ = catch_unwind(|| { let _b = Bomb(true); boom(9) }); println!("not reached"); }
${DEAD}`;
const C = `
#include <stdio.h>
typedef unsigned (*fn)(unsigned);
static void left(int *n) { printf("left C %d\\n", *n); fflush(stdout); }
unsigned c_calls(fn f, unsigned n) { int mark __attribute__((cleanup(left))) = 7; return f(n) + 1; }
unsigned c_dead(fn f, unsigned n) { int mark __attribute__((cleanup(left))) = 8; return f(n) + 2; }
`;
const MAIN = `void probe(unsigned); void twice(void); int main(int argc, char **argv) { if (argc > 1) twice(); else { probe(1); probe(5); } return 0; }`;

const run = (command, ...args) => execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const tableBytes = file => parseInt(/\] \.gcc_except_table\s+PROGBITS\s+\w+ \w+ (\w+)/.exec(run("llvm-readelf", "-SW", file))?.[1] ?? "0", 16);

test("a linked exception table goes with its function, and every panic still arrives", { skip: process.platform !== "linux" && "requires Linux, whose objects are ELF" }, () => {
  using work = mkdtempDisposableSync(join(tmpdir(), "unwind-tables-"));
  const at = name => join(work.path, name);
  for (const [name, text] of Object.entries({ "deep.rs": DEEP, "top.rs": TOP, "calls.c": C, "main.c": MAIN })) writeFileSync(at(name), text);
  const rust = ["--edition=2024", "-O", "-C", "embed-bitcode=yes", "-C", "force-frame-pointers=yes", "--out-dir", work.path];
  run("clang", "-O2", "-ffunction-sections", "-fexceptions", "-fPIC", "-c", at("calls.c"), "-o", at("calls.o"));
  run("clang", "-O2", "-c", at("main.c"), "-o", at("main.o"));
  run("rustc", ...rust, "--crate-type=rlib", at("deep.rs"));
  run("rustc", ...rust, "--crate-type=staticlib", "--extern", "deep=" + at("libdeep.rlib"), at("top.rs"));
  run("llvm-ar", "rcsD", at("libtop.a"), at("calls.o"));
  const archive = readFileSync(at("libtop.a")), before = Buffer.from(archive), tables = linkUnwindTables(archive);
  assert.ok(tables > 100, `${tables} tables`); // std has most of them
  assert.equal(linkUnwindTables(archive), 0, "a second time there is nothing to do");
  writeFileSync(at("linked.a"), archive);
  assert.ok(linkUnwindTables(archive, true) > 0, "debug information alone is a change too, which has to be written");
  assert.equal(linkUnwindTables(archive, true), 0);
  assert.notDeepEqual(archive, before);

  const outputs = [];
  for (const icf of ["none", "all"]) {
    const sizes = [];
    for (const name of ["libtop.a", "linked.a"]) {
      const program = at(`${name}-${icf}`);
      run("clang", "-fuse-ld=lld", "-Wl,--gc-sections", "-Wl,--icf=" + icf, at("main.o"), at(name), "-o", program, "-lgcc_eh", "-lpthread", "-ldl", "-lm", "-lc");
      sizes.push(tableBytes(program));
      outputs.push(run(program));
      const twice = spawnSync(program, ["twice"], { encoding: "utf8" });
      assert.equal(twice.signal, "SIGABRT", `${program}: a panic in a destructor that a panic runs ends the program`);
      assert.doesNotMatch(twice.stdout, /not reached/);
    }
    assert.ok(sizes[1] > 0 && sizes[1] < sizes[0] / 2, `icf=${icf}: ${sizes}`);
  }
  assert.equal(new Set(outputs).size, 1);
  const [calm, wild] = [outputs[0].slice(0, outputs[0].indexOf("poisoned")), outputs[0].slice(outputs[0].indexOf("poisoned"))];
  for (const line of ["across crates: 2", "closure: 3", "destructor: 1", "thread: 3", "again: 2", "C: 3", "std: 1"]) assert.match(calm, new RegExp(`^${line}$`, "m"));
  for (const line of ["poisoned: false", "across crates: caught boom 5", "closure: caught boom 5", "left through", "destructor: caught in a destructor", "left bomb", "thread: caught boom 5",
    "left handler", "again: caught boom 5", "left C 7", "C: caught boom 5", "std: caught boom 5", "poisoned: true"]) assert.match(wild, new RegExp(`^${line}$`, "m"));
});

test("a table of several functions, or one that something else refers to, stays as it is", { skip: process.platform !== "linux" && "requires Linux, whose objects are ELF" }, () => {
  using work = mkdtempDisposableSync(join(tmpdir(), "unwind-tables-"));
  const at = name => join(work.path, name);
  const fn = (name, table) => `.section .text.${name},"ax",@progbits\n.globl ${name}\n${name}:\n.cfi_startproc\n.cfi_lsda 0x1b, ${table}\nret\n.cfi_endproc\n`;
  const table = name => `.section .gcc_except_table.${name},"a",@progbits\n${name}:\n.byte 255, 255, 1, 0\n`;
  const linked = (text) => {
    writeFileSync(at("x.s"), text + `.section .note.GNU-stack,"",@progbits\n`);
    run("clang", "-c", at("x.s"), "-o", at("x.o"));
    run("rm", "-f", at("x.a"));
    run("llvm-ar", "rcsD", at("x.a"), at("x.o"));
    const archive = readFileSync(at("x.a")), n = linkUnwindTables(archive);
    writeFileSync(at("x.a"), archive);
    const rows = [...run("llvm-readelf", "-SW", at("x.a")).matchAll(/\] \.gcc_except_table\.(\w+)\s+PROGBITS\s+\w+ \w+ \w+ \w+\s+(\w+)\s/g)].map(m => m[1] + " " + m[2]);
    assert.equal(rows.filter(r => r.endsWith("AL")).length, n);
    return rows;
  };
  assert.deepEqual(linked(fn("one", "ta") + fn("two", "tb") + table("ta") + table("tb")), ["ta AL", "tb AL"]);
  assert.deepEqual(linked(fn("one", "ta") + fn("two", "ta") + fn("three", "tb") + table("ta") + table("tb")), ["ta A", "tb AL"]);
  assert.deepEqual(linked(fn("one", "ta") + fn("two", "tb") + table("ta") + table("tb") + ".data\n.quad ta\n"), ["ta A", "tb AL"]);
});

test("the archives lose debug information, and keep names, unwind records and exception tables", { skip: process.platform !== "linux" && "requires Linux, whose objects are ELF" }, () => {
  using work = mkdtempDisposableSync(join(tmpdir(), "trim-archive-"));
  const at = name => join(work.path, name), sections = file => new Map([...run("llvm-readelf", "-SW", at(file)).matchAll(/\] (\.\S+)\s+\w+\s+\w+ \w+ (\w+)/g)].map(m => [m[1], m[2]]));
  writeFileSync(at("calls.c"), C);
  run("clang", "-g", "-O2", "-ffunction-sections", "-fexceptions", "-c", at("calls.c"), "-o", at("calls.o"));
  for (const name of ["all.a", "kept.a", "trimmed.a"]) run("llvm-ar", "rcsD", at(name), at("calls.o"));
  assert.equal(trimArchive(at("kept.a"), true).tables, 2);
  assert.equal(trimArchive(at("trimmed.a"), false).tables, 2);
  const [all, kept, trimmed] = ["all.a", "kept.a", "trimmed.a"].map(sections), debug = names => [...names.keys()].filter(name => name.includes(".debug"));
  assert.ok(debug(all).length > 4);
  assert.deepEqual(debug(kept), debug(all));
  assert.deepEqual(debug(trimmed), []);
  for (const [name, size] of all) if (/^\.(?:text|eh_frame|gcc_except_table|rodata)/.test(name)) assert.equal(trimmed.get(name), size, name);
  assert.equal(run("llvm-nm", at("trimmed.a")), run("llvm-nm", at("all.a")).replaceAll("all.a", "trimmed.a"));
});
