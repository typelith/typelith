// Verify the external inventory and raw Node stdout without running the compiler.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discoverCases } from '../../../tools/corpus/cases.mjs';
import { nodeRun } from '../../../tools/corpus/reference.mjs';
import * as shims from '../../../tools/corpus/shims.mjs';
import sources from './sources.json' with { type: 'json' };

assert.equal(process.versions.node, '26.12.1');
const root = join(import.meta.dirname, '..');
const programs = discoverCases(root).filter(c => c.suite === 'ecosystem');
const port = join(root, '.vendor/ecosystem/threejs/test');
const entries = readdirSync(port, { recursive: true }).filter(p => p.endsWith('.tests.ts'));
assert.equal(entries.length, 43);
assert.deepEqual(programs.map(c => c.suiteName).sort(), [
  ...entries.map(p => 'threejs/' + p.replace(/\.tests\.ts$/, '')),
  ...Object.keys(sources).map(id => 'drivers/' + id),
].sort());

let tests = 0, assertions = 0;
const scratch = mkdtempSync(join(tmpdir(), 'ecosystem-'));
try {
  for (const c of programs) {
    const result = nodeRun(c, shims, scratch, root);
    assert.equal(result.code, 0, result.skip ?? result.signal ?? c.name);
    const bytes = result.stdout;
    assert(bytes.length > 0 && bytes.equals(readFileSync(c.expectedFile)), c.name);
    if (c.suiteName.startsWith('threejs/')) {
      const lines = bytes.toString().trimEnd().split('\n');
      const summary = /^# tests (\d+) pass \1 fail 0 \| assertions (\d+) pass \2 fail 0$/.exec(lines.pop());
      assert(summary && Number(summary[1]) === lines.length, c.name);
      for (const line of lines) assert.match(line, /^ok   .* \((\d+)\/\1\)$/);
      tests += lines.length;
      assertions += Number(summary[2]);
    }
    console.log('PASS', c.name);
  }
  assert.equal(tests, 642);
  assert.equal(assertions, 3689);
  console.log({ node: process.version, programs: programs.length, tests, assertions });
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
