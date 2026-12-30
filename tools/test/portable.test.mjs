// A release must not say where it was built.
import assert from "node:assert/strict";
import { test } from "node:test";
import { machineNames, machineTraces, readable } from "../build/portable.mjs";

const names = machineNames(["/srv/checkout"], { host: "builder.example", user: "worker", temp: "/scratch/tmp" });
const traces = text => machineTraces(Buffer.from(text), names);

test("paths and names of the machine are found, also in the middle of binary data", () => {
  assert.deepEqual(traces("\0\x01/home/someone/x.rs\0/Users/other/y\0"), ["/home/someone/x.rs", "/Users/other/y"]);
  for (const text of ["/nix/store/abc-gcc/include", "/opt/homebrew/lib", "/Volumes/disk/x", "/private/tmp/x", "/private/var/folders", "/root/.cargo", "/srv/checkout/crates", "/scratch/tmp/x", "/data/worker/x"]) {
    assert.deepEqual(traces("a " + text + " b"), [text]);
  }
  assert.deepEqual(traces("built by worker@builder on builder.example"), ["worker@builder", "builder.example"]);
});

test("what only looks like it is not found", () => {
  assert.deepEqual(traces("/lith/crates /cargo/registry /sysroot/usr/include workers@example the_builder rebuilders /usr/lib/x /homework"), []);
  assert.deepEqual(traces("a /home/u/.fonts b"), [], "a listed string");
  assert.deepEqual(traces("/home/u/.fonts/more"), ["/home/u/.fonts/more"], "is listed whole");
});

test("what cannot be searched is refused", () => {
  assert.throws(() => readable("x.o", Buffer.from("4243c0de00000000", "hex")), /bitcode outside an object/);
  // One section header, whose names are in its own section behind it
  const elf = (name, flags) => {
    const file = Buffer.alloc(192);
    file.writeUInt32BE(0x7f454c46, 0);
    file.writeBigUInt64LE(64n, 0x28); file.writeUInt16LE(64, 0x3a); file.writeUInt16LE(1, 0x3c);
    file.writeBigUInt64LE(flags, 64 + 8); file.writeBigUInt64LE(128n, 64 + 0x18); file.writeBigUInt64LE(32n, 64 + 0x20);
    file.write(name, 129);
    // A program may have the name as a text
    file.write(".zdebug_", 170);
    return file;
  };
  assert.equal(readable("x.so", elf(".debug_info", 0n)).length, 1);
  assert.throws(() => readable("x.so", elf(".zdebug_info", 0n)), /compressed debug information/);
  assert.throws(() => readable("x.so", elf(".debug_info", 0x800n)), /compressed debug information/);
  const macho = name => {
    const file = Buffer.alloc(128);
    file.writeUInt32LE(0xfeedfacf, 0); file.writeUInt32LE(32, 20);
    file.write(name, 40); file.write("__zdebug_", 100);
    return file;
  };
  assert.equal(readable("x.dylib", macho("__debug_info")).length, 1);
  assert.throws(() => readable("x.dylib", macho("__zdebug_info")), /compressed debug information/);
});

test("without a host, text may hold any word, and paths and people are still found", () => {
  const names = machineNames([], { host: "", user: "worker", temp: "/scratch/tmp" }), traces = text => machineTraces(Buffer.from(text), names);
  assert.deepEqual(traces("a value cannot forge tags"), []);
  assert.deepEqual(traces("built in /scratch/tmp/a by worker@builder"), ["/scratch/tmp/a", "worker@builder"]);
});
