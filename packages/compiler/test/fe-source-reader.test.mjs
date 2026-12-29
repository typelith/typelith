// the session's SourceFileReader survives watch rounds only for files the caller calls stable (the toolchain's
// std / lib / platform files); a user file is read again every round and a cached "does not exist" never survives.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SourceFileReader } from '../src/fe/session-graph.ts';

function memFs(files) {
  return {
    readFileUtf8: (p) => files.get(p),
    readFileBytes: (p) => { const text = files.get(p); return text === undefined ? undefined : new TextEncoder().encode(text); },
    fileExists: (p) => files.has(p),
    directoryExists: () => true,
    realpath: (p) => p,
  };
}

test('retainOnly drops user snapshots and negative entries, keeps stable snapshots', () => {
  const files = new Map([['/std/a.ts', 'export const a = 1;'], ['/app/b.ts', 'export const b = 1;']]);
  const reader = new SourceFileReader(memFs(files));
  const std = reader.read('/std/a.ts');
  assert.equal(new TextDecoder().decode(reader.read('/app/b.ts')?.bytes), 'export const b = 1;');
  assert.equal(reader.read('/app/new.ts'), undefined);
  // the next round: b.ts changed without a reported change, new.ts was created
  files.set('/app/b.ts', 'export const b = 2;');
  files.set('/app/new.ts', 'export const n = 1;');
  reader.retainOnly((f) => f.startsWith('/std/'));
  assert.equal(new TextDecoder().decode(reader.read('/app/b.ts')?.bytes), 'export const b = 2;');
  assert.equal(new TextDecoder().decode(reader.read('/app/new.ts')?.bytes), 'export const n = 1;');
  assert.equal(reader.read('/std/a.ts'), std);
});
