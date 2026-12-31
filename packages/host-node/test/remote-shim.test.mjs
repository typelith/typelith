// The cached ORC remote shim belongs to the tools that built it, not to their paths.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { remoteShim } from '../src/remote-shim.mjs';
import { libLlvmNames } from '../../compiler/src/driver/project/host-support.ts';

test('an LLVM or compiler replaced in place builds a new shim', { skip: process.platform === 'win32' && 'NOT RUN: the stand-in compiler is a shell script' }, t => {
  const dir = mkdtempSync(join(tmpdir(), 'lith-shim-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'bin'));
  mkdirSync(join(dir, 'lib'));
  const llvm = join(dir, 'lib', libLlvmNames(process.platform)[0]);
  const compiler = text => writeFileSync(join(dir, 'bin/clang++'), `#!/bin/sh\nfor out; do :; done\nprintf %s "${text}" > "$out"\n`, { mode: 0o755 });
  const env = { PATH: process.env.PATH, LITH_LLVM: join(dir, 'bin') };
  const build = () => remoteShim(env, join(dir, 'cache'));
  writeFileSync(llvm, 'llvm A');
  compiler('one');
  const first = build();
  assert.equal(readFileSync(first, 'utf8'), 'one');
  assert.equal(build(), first);
  compiler('two');
  const second = build();
  assert.equal(readFileSync(second, 'utf8'), 'two');
  writeFileSync(llvm, 'llvm B');
  assert.notEqual(build(), second);
});
