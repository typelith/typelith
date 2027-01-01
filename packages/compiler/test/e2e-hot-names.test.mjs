// What an object has under a name is the same after a hot patch as after a cold start: for a class that the patch brings, for a name that no code
// used before, for the name and length of a function, and for a static member that a known class gains, which restarts the program, as does a method of
// Object.prototype that the program did not hold.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { nativeLith } from '../../../tools/lib/native-lith.mjs';
import { stopping } from './support/process-group.mjs';

const SHOW = `const shown = (f: () => unknown): string => { try { const v = f(); return typeof v === "function" ? "function" : typeof v === "object" ? "object" : String(v); } catch (e) { return (e as Error).name; } };
`;
const LOOP = `let last = "";
setInterval(() => { const s = probe(); if (s !== last) { last = s; console.log("probe=" + s); } }, 10);
`;
const READS = ['shown(() => (o as { valueOf: unknown }).valueOf)', 'shown(() => (o as { valueOf(): unknown }).valueOf())'];
const source = ({ statics = '', classes = '', made = '', reads = [], tail = LOOP }) => `class Old { z = 1; ${statics} }
${classes}function plain(a: number, b: number): number { return a + b; }
${SHOW}function see(o: unknown): string { return [${[...READS, ...reads].join(', ')}].join(); }
function probe(): string { return [new Old(), { a: 1 }, Old, plain${made}].map(see).join("|"); }
${tail}`;

const brought = { classes: 'class Setter { set valueOf(v: unknown) { void v; } }\nclass Plain { y = 1; }\nclass Field { valueOf = 1; }\n', made: ', new Setter(), new Plain(), new Field()' };
const named = ['shown(() => (o as { hasOwnProperty: unknown }).hasOwnProperty)', 'shown(() => (o as { hasOwnProperty(k: string): unknown }).hasOwnProperty("a"))'];
const functions = ['shown(() => (o as { name: unknown }).name)', 'shown(() => (o as { length: unknown }).length)'];
const only = ['shown(() => (o as { only: unknown }).only)', 'shown(() => "only" in (o as object))'];
// The third part: why the edit restarts the program, where it does.
const EDITS = [
  ['a class with only a setter', { ...brought }],
  ['a name that no code used before', { ...brought, reads: named }, /missing_symbol/],
  ['the name and length of a function', { ...brought, reads: [...named, ...functions] }],
  ['a static member of a known class', { ...brought, reads: [...named, ...functions, ...only], statics: 'static only(): number { return 3; }' }, /class 'Old' static member 'only' changed/],
];

async function waitFor(get, re, child, ms = 60000) {
  const deadline = performance.now() + ms;
  while (performance.now() < deadline) {
    const found = re.exec(get());
    if (found) return found;
    if (child.exitCode !== null || child.signalCode !== null) break;
    await new Promise(r => setTimeout(r, 20));
  }
  throw new Error(`timeout or exit (${child.exitCode ?? child.signalCode}) waiting for ${re}; output:\n${get()}`);
}

test('names after a hot patch are those of a cold start', { timeout: 300000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lith-hot-names-')), cache = mkdtempSync(join(tmpdir(), 'lith-hot-names-cache-'));
  try {
    writeFileSync(join(dir, 'package.json'), '{"name":"hot-names","type":"module"}');
    const cold = join(dir, 'cold.ts'), main = join(dir, 'main.ts');
    const expected = EDITS.map(([what, edit]) => {
      writeFileSync(cold, source({ ...edit, tail: 'console.log("probe=" + probe());\n' }));
      const r = spawnSync(nativeLith(), ['run', cold, '--cache-dir', cache], { encoding: 'utf8' });
      assert.equal(r.status, 0, `${what}: ${r.stderr}`);
      return /^probe=.*$/m.exec(r.stdout)[0];
    });
    writeFileSync(main, source({}));
    const child = spawn(nativeLith(), ['watch', '--run', main, '--jobs', '2', '--cache-dir', cache], { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let log = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', b => { log += b; });
    await using _watch = stopping(child);
    await waitFor(() => log, /^probe=.*\n/m, child);
    await waitFor(() => log, /\[hot-ready\]/, child);
    for (const [i, [what, edit, restart]] of EDITS.entries()) {
      const at = log.length;
      writeFileSync(main, source(edit));
      const [line] = await waitFor(() => log.slice(at), /^probe=.*\n/m, child);
      // The report of an edit is its last line: what comes after it belongs to the next edit
      await waitFor(() => log.slice(at), /^\[hot-revision\].*\n/m, child);
      assert.equal(line.trim(), expected[i], what);
      if (restart === undefined) assert.doesNotMatch(log.slice(at), /\[hot-(restart|rollback)\]/, what);
      else assert.match(log.slice(at), new RegExp(`\\[hot-restart\\] .*${restart.source}|\\[hot-restart\\] ${restart.source}`), what);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(cache, { recursive: true, force: true });
  }
});
