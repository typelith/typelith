// The reader of the conda-forge packages that release.json names instead of an LLVM of our own.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import { llvmMembers } from '../src/host/commands/llvm.ts';

const io = { digest: bytes => createHash('sha256').update(bytes).digest('hex'), decompress: bytes => zstdDecompressSync(bytes) };

/** A tar of `members` ({ name, data } or { name, link }), each with its name in a pax header as conda writes long ones. */
function tar(members) {
  const block = (name, type, data, link = '') => {
    const header = Buffer.alloc(512);
    header.write(name, 0);
    header.write('0000755\0', 100);
    header.write(data.length.toString(8).padStart(11, '0'), 124);
    header.write(type, 156);
    header.write(link, 157);
    return [header, data, Buffer.alloc(-data.length & 511)];
  };
  const record = (key, value) => {
    const body = ` ${key}=${value}\n`;
    let length = body.length;
    while (String(length).length + body.length !== length) length = String(length).length + body.length;
    return length + body;
  };
  return Buffer.concat([...members.flatMap(({ name, data = '', link }) => [...block('././@PaxHeader', 'x', Buffer.from(record('path', name))),
    ...block('cut', link === undefined ? '0' : '2', Buffer.from(data), link)]), Buffer.alloc(1024)]);
}

/** A .conda file: a zip with one stored member, and another behind it. With `zip64` its sizes are in the extra field, as conda writes large ones. */
function conda(members, zip64) {
  const name = Buffer.from('pkg-x-1.tar.zst'), data = zstdCompressSync(tar(members));
  const local = Buffer.alloc(30), central = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(name.length, 26);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt16LE(name.length, 28);
  const extra = Buffer.alloc(zip64 ? 20 : 0), tail = Buffer.from('a member behind it, which is no part of the zstd stream');
  if (zip64) {
    central.writeUInt32LE(0xffffffff, 20);
    central.writeUInt32LE(0xffffffff, 24);
    central.writeUInt16LE(extra.length, 30);
    extra.writeUInt16LE(1, 0);
    extra.writeUInt16LE(16, 2);
    extra.writeBigUInt64LE(BigInt(data.length), 4);
    extra.writeBigUInt64LE(BigInt(data.length), 12);
  }
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(30 + name.length + data.length + tail.length, 16);
  return Buffer.concat([local, name, data, tail, central, name, extra, end]);
}

function read(members, take, change = {}, zip64 = false) {
  const bytes = conda(members, zip64);
  const file = { platform: 'linux/amd64', url: 'https://example.invalid/x.conda', sha256: io.digest(bytes), size: bytes.length, group: 'llvm', take, ...change };
  return llvmMembers({ ...io, read: path => { assert.equal(path, '/d/x.conda'); return bytes; } }, { version: '23', files: [file] }, 'x86_64-unknown-linux-gnu', 'llvm', '/d');
}

const long = 'lib/clang/23/include/' + 'h'.repeat(120) + '.h';

test('the wanted files come as regular files, through links, and a tree without what is in another package', async () => {
  const found = await read([
    { name: 'lib/libz.so.1.3', data: 'z' }, { name: 'lib/libz.so.1', link: 'libz.so.1.3' },
    { name: long, data: 'header' }, { name: 'lib/clang/23/include/omp.h', link: '../../../../include/omp.h' },
    { name: 'bin/not-wanted', data: 'n' },
  ], { 'lib/libz.so.1': 'lib/libz.so.1', 'lib/clang/23/include/': 'lib/clang/23/include/' });
  assert.deepEqual([...found].map(([path, m]) => [path, Buffer.from(m.data).toString(), m.executable]),
    [['lib/libz.so.1', 'z', true], [long, 'header', true]]);
});

test('a changed file, a missing one and a path that leaves the package are refused', async () => {
  const one = [{ name: 'bin/a', data: 'a' }], take = { 'bin/a': 'bin/a' };
  await assert.rejects(read(one, take, { sha256: '0'.repeat(64) }), /digest or length mismatch/);
  await assert.rejects(read(one, { 'bin/b': 'bin/b' }), /has no bin\/b/);
  await assert.rejects(read([...one, { name: '../x', data: 'x' }], take), /leaves it/);
  await assert.rejects(read([...one, { name: 'bin/c', link: '../../x' }], take), /leaves it/);
  await assert.rejects(read([...one, { name: '/x', data: 'x' }], take), /Invalid path/);
  await assert.rejects(read(one, { 'bin/a': '../a' }), /leaves it/);
  await assert.rejects(read(one, take, { platform: 'linux/arm64' }), /LITH_LLVM/);
});

test('the packages that a directory lacks are named together', async () => {
  const file = name => ({ platform: 'linux/amd64', url: 'https://example.invalid/' + name, sha256: '', size: 0, group: 'llvm', take: {} });
  await assert.rejects(llvmMembers({ ...io, read: () => { throw Error('ENOENT'); } }, { version: '23', files: [file('a.conda'), file('b.conda')] },
    'x86_64-unknown-linux-gnu', 'llvm', '/d'), /\/d lacks.*\nhttps:\/\/example\.invalid\/a\.conda\nhttps:\/\/example\.invalid\/b\.conda$/);
});

test('the size of a large member is read from the zip64 field, so that nothing behind the member is unpacked', async () => {
  const found = await read([{ name: 'bin/a', data: 'a' }], { 'bin/a': 'bin/a' }, {}, true);
  assert.equal(Buffer.from(found.get('bin/a').data).toString(), 'a');
});
