import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { remoteShim } from '../../host-node/src/remote-shim.mjs';
import { RemoteHotJit, SEG_EH_FRAME } from '../src/orc-remote.ts';

const compileRemoteShim = dir => remoteShim({ ...process.env, LITH_HOME: undefined }, dir);

test('JITLink relocates a patch against executor addresses across batches', t => {
  const dir = mkdtempSync(join(tmpdir(), 'lith-orc-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const library = compileRemoteShim(dir), obj = join(dir, 'patch.o');
  execFileSync('clang', ['-x', 'c', '-c', '-fPIC', '-fno-asynchronous-unwind-tables', '-', '-o', obj],
    { input: 'extern int target; __attribute__((visibility("hidden"))) int *ptr = &target; int *entry(void) { return ptr; }' });
  const jit = new RemoteHotJit(library, 16384);
  try {
    const target = 0x700010008n;
    jit.defineAbsolute('target', target);
    for (const base of [0x200000000n, 0x400000000n]) {
      jit.beginBatch(base, 0x100000n);
      assert.equal(jit.lookup('target'), target, 'executor symbols survive beginBatch');
      jit.addObject(readFileSync(obj));
      const entry = jit.lookup('entry'), ptr = jit.lookup('ptr');
      const segments = jit.seal();
      assert.ok(segments.some(s => (s.protection & 4) && entry >= s.address && entry < s.address + s.size));
      const data = segments.find(s => ptr >= s.address && ptr + 8n <= s.address + s.size);
      assert.ok(data.protection & 2);
      assert.equal(Buffer.from(data.content).readBigUInt64LE(Number(ptr - data.address)), target);
      assert.ok(segments.every(s => s.address >= base && s.address + s.size <= base + 0x100000n));
    }
    // A not-yet-requested executor symbol still conflicts with a strong definition.
    // Failed additions must not leak into the next reservation.
    jit.defineAbsolute('entry', target);
    jit.beginBatch(0x500000000n, 0x100000n);
    assert.throws(() => jit.addObject(readFileSync(obj)), /Duplicate definition/i);
    jit.beginBatch(0x600000000n, 0x100000n);
    assert.equal(jit.lookup('entry'), target);
    assert.throws(() => jit.defineAbsolute('entry', target + 8n), /cannot rebind/);
    assert.throws(() => jit.lookup('ptr'), /not found/i);
  } finally { jit.dispose(); }
});

test('a refused absolute symbol leaves no address behind for later batches', t => {
  const dir = mkdtempSync(join(tmpdir(), 'lith-orc-refused-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const library = compileRemoteShim(dir), obj = join(dir, 'patch.o');
  execFileSync('clang', ['-x', 'c', '-c', '-fPIC', '-fno-asynchronous-unwind-tables', '-', '-o', obj], { input: 'int entry(void) { return 1; }' });
  const jit = new RemoteHotJit(library, 16384);
  try {
    jit.beginBatch(0x200000000n, 0x100000n);
    jit.addObject(readFileSync(obj));
    assert.throws(() => jit.defineAbsolute('entry', 0x700010008n), /Duplicate definition/i);
    assert.throws(() => jit.defineAbsolute('entry', 0x700010008n), /Duplicate definition/i, 'a retry is refused again');
    jit.beginBatch(0x400000000n, 0x100000n);
    assert.throws(() => jit.lookup('entry'), /not found/i);
  } finally { jit.dispose(); }
});

test('JITLink captures and emits relocated .eh_frame range for objects with unwind tables', t => {
  const dir = mkdtempSync(join(tmpdir(), 'lith-orc-eh-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const library = compileRemoteShim(dir), obj = join(dir, 'unwind.o');
  // Compile WITH unwind tables (and force DWARF .eh_frame on Darwin arm64, matching LLVM emitObject).
  const ccFlags = ['-x', 'c', '-c', '-fPIC', '-fasynchronous-unwind-tables', '-fexceptions'];
  if (process.platform === 'darwin') ccFlags.push('-femit-dwarf-unwind=always');
  execFileSync('clang', [...ccFlags, '-', '-o', obj], {
    input: 'extern void sink(const char *); static const char msg[] = "eh-rodata-check"; int caller(void) { sink(msg); return msg[0]; }\n',
  });
  const jit = new RemoteHotJit(library, 16384);
  try {
    jit.defineAbsolute('sink', 0x700020000n);
    const base = 0x300000000n;
    jit.beginBatch(base, 0x100000n);
    jit.addObject(readFileSync(obj));
    const caller = jit.lookup('caller');
    const segments = jit.seal();
    assert.ok(segments.some(s => (s.protection & 4) && caller >= s.address && caller < s.address + s.size), 'caller is in RX segment');
    const ehDescs = segments.filter(s => s.protection === SEG_EH_FRAME);
    assert.equal(ehDescs.length, 1, 'expected exactly one SEG_EH_FRAME descriptor');
    const eh = ehDescs[0];
    assert.equal(eh.content.length, 0, 'SEG_EH_FRAME descriptor carries no duplicate payload bytes');
    assert.ok(eh.size >= 8n, `expected non-trivial .eh_frame size, got ${eh.size}`);
    const owner = segments.find(s => (s.protection === 1 || s.protection === 3) && eh.address >= s.address && eh.address + eh.size <= s.address + s.size);
    assert.ok(owner, 'SEG_EH_FRAME range must lie inside a committed non-executable data segment');
    assert.equal(owner.protection, 1);
    // The constants and the frame share the read-only segment. Of a Mach-O object JITLink makes every section that is not code
    // writable, its constants too: there they lie in the writable segment, and the frame stays read-only.
    const constant = segments.find(s => Buffer.from(s.content).includes('eh-rodata-check'));
    if (process.platform === 'darwin') assert.equal(constant?.protection, 3, 'the constant of a Mach-O object is in the writable segment');
    else assert.equal(constant, owner, 'frame and constant share the read-only segment');
    // Walk DWARF CIE/FDE records inside the relocated data segment and verify CIE, FDE, and 4-byte null terminator.
    const rel = Number(eh.address - owner.address);
    const size = Number(eh.size);
    const bytes = new Uint8Array(size);
    const avail = Math.max(0, Math.min(size, owner.content.length - rel));
    if (avail > 0) bytes.set(owner.content.subarray(rel, rel + avail));
    const view = new DataView(bytes.buffer);
    let pos = 0, cies = 0, fdes = 0, terminated = false;
    while (pos + 4 <= size) {
      const len = view.getUint32(pos, true);
      if (len === 0) { terminated = true; break; }
      assert.ok(len >= 4 && pos + 4 + len <= size, `invalid DWARF record at ${pos}: len=${len}, size=${size}`);
      const cieId = view.getUint32(pos + 4, true);
      if (cieId === 0) cies++; else fdes++;
      pos += 4 + len;
    }
    assert.ok(cies >= 1, `expected >= 1 CIE in .eh_frame, got ${cies}`);
    assert.ok(fdes >= 1, `expected >= 1 FDE in .eh_frame, got ${fdes}`);
    assert.equal(terminated, true, '.eh_frame must end with a 4-byte zero null terminator');

    // Reserve a single Apple Silicon sized arena on every host. Link each
    // batch afresh at the previous high water mark, including relocation.
    const page = 16384n, capacity = 512n * 1024n * 1024n;
    let cursor = base;
    const bytesIn = readFileSync(obj);
    for (let i = 0; i < 10000; i++) {
      jit.beginBatch(cursor, base + capacity - cursor);
      jit.addObject(bytesIn);
      const entry = jit.lookup('caller');
      const batch = jit.seal();
      assert.ok(batch.some(s => s.protection === 5 && entry >= s.address && entry < s.address + s.size));
      assert.ok(batch.some(s => s.protection === SEG_EH_FRAME));
      let next = cursor;
      for (const s of batch) {
        assert.ok(s.address >= cursor);
        const end = (s.address + s.size + page - 1n) / page * page;
        if (end > next) next = end;
      }
      assert.ok(next > cursor && next - cursor <= 3n * page, 'RX + RO + optional RW');
      cursor = next;
    }
    assert.ok(cursor <= base + capacity);
    console.log('10,000 linked batches at 16 KiB/page, remaining bytes', Number(base + capacity - cursor));
  } finally { jit.dispose(); }
});
