// Asset variant suffixes split only on a valid extension inside the basename.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assetObjects, assetPaths } from '../src/driver/project/assets.ts';

function variantsOf(path) {
  return assetPaths(new Map([['asset://0123456789abcdef', path]]));
}

test('assetPaths preserves variants for normal files with extensions', () => {
  assert.deepEqual(variantsOf('/dir/icon.png'), [
    '/dir/icon.png',
    '/dir/icon@2x.png',
    '/dir/icon@3x.png',
    '/dir/icon.dark.png',
    '/dir/icon.dark@2x.png',
    '/dir/icon@2x.dark.png',
    '/dir/icon.dark@3x.png',
    '/dir/icon@3x.dark.png',
  ]);
  assert.deepEqual(variantsOf('/a.b/icon.tar.gz').slice(0, 4), [
    '/a.b/icon.tar.gz',
    '/a.b/icon.tar@2x.gz',
    '/a.b/icon.tar@3x.gz',
    '/a.b/icon.tar.dark.gz',
  ]);
});

test('assetPaths does not split on dots in parent directories for extensionless files', () => {
  assert.deepEqual(variantsOf('/a.b/icon'), [
    '/a.b/icon',
    '/a.b/icon@2x',
    '/a.b/icon@3x',
    '/a.b/icon.dark',
    '/a.b/icon.dark@2x',
    '/a.b/icon@2x.dark',
    '/a.b/icon.dark@3x',
    '/a.b/icon@3x.dark',
  ]);
});

test('assetPaths does not slice the last character of extensionless files with no dots', () => {
  assert.deepEqual(variantsOf('/dir/icon'), [
    '/dir/icon',
    '/dir/icon@2x',
    '/dir/icon@3x',
    '/dir/icon.dark',
    '/dir/icon.dark@2x',
    '/dir/icon@2x.dark',
    '/dir/icon.dark@3x',
    '/dir/icon@3x.dark',
  ]);
  assert.deepEqual(variantsOf('icon').slice(0, 4), [
    'icon',
    'icon@2x',
    'icon@3x',
    'icon.dark',
  ]);
});

test('assetPaths treats leading dot of hidden files as part of the stem, not an extension', () => {
  assert.deepEqual(variantsOf('/dir/.icon'), [
    '/dir/.icon',
    '/dir/.icon@2x',
    '/dir/.icon@3x',
    '/dir/.icon.dark',
    '/dir/.icon.dark@2x',
    '/dir/.icon@2x.dark',
    '/dir/.icon.dark@3x',
    '/dir/.icon@3x.dark',
  ]);
  assert.deepEqual(variantsOf('.icon').slice(0, 4), [
    '.icon',
    '.icon@2x',
    '.icon@3x',
    '.icon.dark',
  ]);
  assert.deepEqual(variantsOf('/dir/.icon.png').slice(0, 4), [
    '/dir/.icon.png',
    '/dir/.icon@2x.png',
    '/dir/.icon@3x.png',
    '/dir/.icon.dark.png',
  ]);
  assert.deepEqual(variantsOf('/dir/icon.').slice(0, 4), [
    '/dir/icon.',
    '/dir/icon.@2x',
    '/dir/icon.@3x',
    '/dir/icon..dark',
  ]);
});

test('assetObjects emits variants for dotted parent dir, extensionless, and hidden assets', async () => {
  const dirs = new Map([
    ['/', ['a.b', 'dir']],
    ['/a.b', ['icon', 'icon@2x']],
    ['/dir', ['badge', 'badge.dark', '.hidden', '.hidden@2x', '.hidden.png', '.hidden.dark.png']],
  ]);
  const files = new Map();
  const host = {
    assetDirectory: (dir) => dirs.get(dir) ?? [],
    join: (...parts) => parts.join('/'),
    writeFile: (path, text) => { files.set(path, text); },
    runTool: async () => ({ status: 0, stdout: '', stderr: '' }),
  };
  const tc = { platform: 'darwin', triple: 'arm64-apple-macosx14.0', linker: 'clang' };
  const assets = new Map([
    ['asset://0000000000000001', '/a.b/icon'],
    ['asset://0000000000000002', '/dir/badge'],
    ['asset://0000000000000003', '/dir/.hidden'],
    ['asset://0000000000000004', '/dir/.hidden.png'],
  ]);
  const out = await assetObjects(host, tc, '/tmp/out', assets, false);
  assert.deepEqual(out, ['/tmp/out/assets.o']);
  const asm = files.get('/tmp/out/assets.s');
  assert.ok(asm, 'assets.s written');
  for (const expected of [
    '.incbin "/a.b/icon"',
    '.incbin "/a.b/icon@2x"',
    '.incbin "/dir/badge"',
    '.incbin "/dir/badge.dark"',
    '.incbin "/dir/.hidden"',
    '.incbin "/dir/.hidden@2x"',
    '.incbin "/dir/.hidden.png"',
    '.incbin "/dir/.hidden.dark.png"',
  ]) {
    assert.ok(asm.includes(expected), `missing ${expected} in:\n${asm}`);
  }
  assert.equal(asm.includes('/a@2x.b/'), false);
  assert.equal(asm.includes('/dir/badg.darke'), false);
  assert.equal(asm.includes('/dir/@2x.hidden'), false);
});
