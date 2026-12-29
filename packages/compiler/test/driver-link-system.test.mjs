// A Linux without the C library's development files: the link names the packages, not the files that lld misses.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { link } from '../src/driver/toolchain/link.ts';

const tc = { triple: 'aarch64-unknown-linux-gnu', cpu: 'generic', features: '', liblith: 'l.a', allocator: 'a.o', linker: 'clang', systemLibs: [] };
/** A host whose link fails and whose clang finds only `there`. */
const host = there => ({ platform: 'linux', runTool: async (_, args) => {
  const file = /^-print-file-name=(.*)$/.exec(args[0])?.[1];
  if (file === undefined) return { status: 1, stdout: '', stderr: 'ld.lld: error: boom' };
  return { status: 0, stdout: (there.includes(file) ? '/usr/lib/' + file : file) + '\n', stderr: '' };
} });

test('a failed link names the packages with what is missing', async () => {
  await assert.rejects(link(host([]), tc, ['x.o'], 'prog', []), e => /libc6-dev.*glibc-devel.* and libgcc-<version>-dev/.test(e.message) && !e.message.includes('boom'));
  await assert.rejects(link(host(['Scrt1.o']), tc, ['x.o'], 'prog', []), e => /libgcc-<version>-dev/.test(e.message) && !e.message.includes('libc6-dev'));
});

test('any other failure of a link stays what it is, also with a sysroot', async () => {
  await assert.rejects(link(host(['Scrt1.o', 'libgcc.a']), tc, ['x.o'], 'prog', []), /link failed \(clang, exit code 1\):\nld\.lld: error: boom/);
  await assert.rejects(link(host([]), { ...tc, linkerFlags: ['--sysroot=/s'] }, ['x.o'], 'prog', []), /boom/);
});
