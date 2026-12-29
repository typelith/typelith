// A hot-patched member call whose property is missing or not a function must throw TypeError, like Node, instead
// of handing the NaN-boxed property value to lith_cg_call as a ClosureObject* (segfault before the fix).
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { nativeLith } from '../../../tools/lib/native-lith.mjs';
import { stopGroup } from './support/process-group.mjs';

// A union of class receivers makes `r.run()` a selector call (an interface member, an optional member or a getter reads the
// property and calls the closure instead). v1 never calls `.run`, so the patch's `run` selector is fresh and its stub
// always goes through lith_cg_call_member, which reads the property by name: a method (callable), a genuinely missing
// property (`declare` emits no field), and an own property planted through a computed-key write (5 and null; TS cannot
// type them and a typed field slot would reject them at the store). Node runs the same source for the expected line.
const PRELUDE = `class Runner { run(): number { return 7; } }
class Missing { declare run: () => number; }
class Box<T> { run: T; constructor(run: T) { this.run = run; } }
type AnyRunner = Runner | Missing | Box<() => number>;
const receivers: AnyRunner[] = [new Runner(), new Missing(),
  new Box<number>(5) as unknown as Box<() => number>, new Box<null>(null) as unknown as Box<() => number>];
`;
const CALL = `function call(r: AnyRunner): string {
  try { return "ok " + r.run(); } catch (e) { return e instanceof TypeError ? "TypeError" : "other " + String(e); }
}
function probe(): string { return receivers.map(call).join("|"); }
`;
const V1 = `${PRELUDE}function probe(): string { return "v1"; }
`;
const LOOP = `let last = "";
setInterval(() => { const s = probe(); if (s !== last) { last = s; console.error("probe=" + s); } }, 10);
`;

async function waitFor(get, re, child, ms = 60000) {
  const deadline = performance.now() + ms;
  while (performance.now() < deadline) {
    if (re.test(get())) return;
    if (child.exitCode !== null || child.signalCode !== null) break;
    await new Promise(r => setTimeout(r, 20));
  }
  throw new Error(`timeout or exit (${child.exitCode ?? child.signalCode}) waiting for ${re}; stderr:\n${get()}`);
}

test('A01 hot member call on a missing or non-function property throws TypeError like Node', { timeout: 150000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lith-hot-call-member-'));
  const cache = mkdtempSync(join(tmpdir(), 'lith-hot-call-member-cache-'));
  try {
    writeFileSync(join(dir, 'package.json'), '{"name":"hot-call-member","type":"module"}');
    const truth = join(dir, 'truth.ts');
    writeFileSync(truth, `${PRELUDE}${CALL}console.log(probe());\n`);
    const node = spawnSync(process.execPath, ['--no-warnings', truth], { encoding: 'utf8' });
    assert.equal(node.status, 0, node.stderr);
    const expected = node.stdout.trim();
    assert.equal(expected, 'ok 7|TypeError|TypeError|TypeError');

    const main = join(dir, 'main.ts');
    writeFileSync(main, V1 + LOOP);
    const child = spawn(nativeLith(), ['watch', '--run', main, '--jobs', '2', '--cache-dir', cache],
      { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let stderr = '';
    child.stderr.on('data', b => { stderr += b; });
    child.stdout.on('data', b => { stderr += b; });
    try {
      await waitFor(() => stderr, /probe=v1/, child);
      await waitFor(() => stderr, /\[hot-ready\]/, child);
      writeFileSync(main, PRELUDE + CALL + LOOP);
      await waitFor(() => stderr, new RegExp(`probe=${expected.replaceAll('|', '\\|')}`), child);
      assert.doesNotMatch(stderr, /\[hot-(restart|rollback)\]/, 'the edit must apply as a hot patch');
    } finally {
      await stopGroup(child);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(cache, { recursive: true, force: true });
  }
});
