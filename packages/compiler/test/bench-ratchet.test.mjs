// The PMU ratchet never reports OK without a baseline; rt-entries scans jit.rs; the JSON exemption list only shrinks.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DEFAULT_RATCHET_BASELINE, loadRatchetBaseline, ratchetResult, tightenRatchet } from '../../../tools/bench.mjs';
import { parseInstructions } from '../../../tools/lib/ratchet.mjs';
import { scan } from '../../../tools/gates/rt-entries.mjs';
import { CORE_JSON_EXEMPT, checkCoreJsonExemptList, checkNoCoreJson } from '../../../tools/gates/surface.mjs';

const ids = ['derived-fields', 'shape16-read'];
const dir = t => { const d = mkdtempSync(join(tmpdir(), 'ratchet-')); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };

test('a missing baseline file, a missing target key and a missing probe value are all errors (exit 2), never OK', t => {
  const d = dir(t);
  assert.match(loadRatchetBaseline(join(d, 'none.json'), 'linux-x64-perf', ids).error, /baseline file does not exist/);
  writeFileSync(join(d, 'b.json'), JSON.stringify({ targets: { 'linux-arm64-perf': { 'derived-fields': 1, 'shape16-read': 2 } } }));
  assert.match(loadRatchetBaseline(join(d, 'b.json'), 'linux-x64-perf', ids).error, /missing the current target key linux-x64-perf/);
  writeFileSync(join(d, 'flat.json'), JSON.stringify({ probes: { 'derived-fields': 1 } }));
  assert.match(loadRatchetBaseline(join(d, 'flat.json'), 'linux-x64-perf', ids).error, /missing the current target key/, 'the old flat fallback is gone');
  writeFileSync(join(d, 'p.json'), JSON.stringify({ targets: { 'linux-x64-perf': { 'derived-fields': 1 } } }));
  assert.match(loadRatchetBaseline(join(d, 'p.json'), 'linux-x64-perf', ids).error, /missing probe values: shape16-read/);
  writeFileSync(join(d, 'bad.json'), '{');
  assert.match(loadRatchetBaseline(join(d, 'bad.json'), 'k', ids).error, /not valid JSON/);
  writeFileSync(join(d, 'ok.json'), JSON.stringify({ targets: { 'linux-x64-perf': { 'derived-fields': 10, 'shape16-read': 20 } } }));
  assert.deepEqual(loadRatchetBaseline(join(d, 'ok.json'), 'linux-x64-perf', ids).map, { 'derived-fields': 10, 'shape16-read': 20 });
  assert.match(DEFAULT_RATCHET_BASELINE, /tools\/bench\/ratchet-baseline\.json$/);
});
test('rt-entries scans the JIT entry table (jit.rs) too', () => {
  const rows = scan();
  assert.ok(rows.some(r => r.symbol === 'lithrt_fire_hot_reload'), 'jit.rs entries are scanned');
  assert.ok(rows.some(r => r.symbol === 'lithrt_gc_alloc'), 'entries.rs entries are scanned');
});
test('rt-entries --list drains buffered stdout before exiting', () => {
  const file = fileURLToPath(new URL('../../../tools/gates/rt-entries.mjs', import.meta.url));
  // Hold writes until the next turn, independently of kernel pipe capacity.
  const preload = 'process.stdout.cork(); setImmediate(() => process.stdout.uncork());';
  const r = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(preload), file, '--list'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^lithrt_fire_hot_reload\t/m);
  assert.match(r.stdout, /^rt-entries: /m);
});
test('CORE_JSON_EXEMPT is a two-way ratchet: a missing file or a file without JSON uses is a finding', t => {
  const root = new URL('../../../', import.meta.url).pathname;
  assert.deepEqual(checkNoCoreJson(root), []);
  assert.deepEqual(checkCoreJsonExemptList(root), []);
  // a file with no JSON use is never exempt, whatever it is named
  for (const rel of ['packages/compiler/src/driver/project/prefix.ts', 'packages/compiler/src/hir/tree/dump.ts']) assert.ok(!CORE_JSON_EXEMPT.has(rel), `${rel} holds no JSON call`);
  const d = dir(t);
  const undocumented = [...CORE_JSON_EXEMPT][0];
  mkdirSync(join(d, undocumented, '..'), { recursive: true });
  writeFileSync(join(d, undocumented), 'export const x = 1;\n');
  const problems = checkCoreJsonExemptList(d).join('\n');
  assert.match(problems, /no longer has JSON/);
  assert.match(problems, /does not exist/);
});

test('PMU median ignores an outlier and only growth strictly over the threshold fails', () => {
  assert.deepEqual(ratchetResult([9999, 105, 93, 110, 102], 100, 5),
    { instructions: 105, baseline: 100, deltaPct: 5, status: 'OK' });
  assert.match(ratchetResult([106, 106, 80], 100, 5).status, /REGRESS/);
  assert.equal(ratchetResult([10, 20, 30], undefined, 5).status, 'INIT');
});

// gates.mjs takes the step's quiet window (a box-wide exclusive joblock lease) before the ratchet finds perf missing. On the
// box's real queue that request sat at the head waiting for another slot's heavy job to finish and stalled every test job
// queued behind it, so this test, which measures nothing, gets a private queue: joblock keeps its FIFO, locks and
// lease state under $HOME/.cache/lith.
test('missing perf is NOT-RUN even with prebuilt probes', t => {
  const gate = fileURLToPath(new URL('../../../tools/gates.mjs', import.meta.url));
  const d = dir(t);
  const home = dir(t);
  // A lease this run inherited (gates --full) lives in the real queue, not in the private one
  const { LITH_LEASE: _lease, LITH_LEASE_SIZE: _size, ...inherited } = process.env;
  // bench takes perf from PATH: one that measures nothing stands for a box without it
  const absent = join(d, 'no-perf');
  mkdirSync(absent);
  writeFileSync(join(absent, 'perf'), '#!/bin/sh\nexit 127\n', { mode: 0o755 });
  const r = spawnSync(process.execPath, [gate, '--ratchet-only', d], {
    env: { ...inherited, HOME: home, PATH: `${absent}:${inherited.PATH}` }, encoding: 'utf8',
  });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stdout, /NOT-RUN/);
  assert.doesNotMatch(r.stdout, /PASS/);
});

test('explicit updates tighten improvements and retain old limits even for small increases', () => {
  const old = { a: 100, b: 100, c: 99 };
  assert.deepEqual(tightenRatchet(old, { a: 95, b: 101 }), { a: 95, b: 100, c: 99 });
  assert.deepEqual(old, { a: 100, b: 100, c: 99 });
});

test('perf output: one kind of core counts, and two kinds are never added up', () => {
  assert.equal(parseInstructions('3958489789,,instructions:u,1203456789,100.00,,\n'), 3958489789);
  const hybrid = (core, atom) => `${atom},,cpu_atom/instructions/u,0,0.00,,\n${core},,cpu_core/instructions/u,1203456789,100.00,,\n`;
  assert.equal(parseInstructions(hybrid('4267000000', '<not counted>')), 4267000000);
  assert.equal(parseInstructions(hybrid('<not counted>', '4267000000')), 4267000000, 'pinned to the other kind');
  assert.equal(parseInstructions(hybrid('4000000000', '267000000')), undefined, 'the program moved between the kinds');
  assert.equal(parseInstructions(hybrid('<not supported>', '<not counted>')), undefined);
  assert.equal(parseInstructions('Error: no permission\n'), undefined);
  assert.equal(parseInstructions('12,,cycles:u,1,100.00,,\n'), undefined);
});
