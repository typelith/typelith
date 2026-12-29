// `value.name()` on a type parameter goes to the receiver's class by a send. In a hot image the class's method can be replaced
// and a patch can add the first own property of that name: both must be what the unpatched caller reaches.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { nativeLith } from '../../../tools/lib/native-lith.mjs';
import { stopGroup } from './support/process-group.mjs';

const source = (body, extra = '') => `interface Named { name(): string }
class Root { name(): string { return "root"; } }
class A extends Root {
  override name(): string { return "${body}"; }
  mask(): void { ${extra} }
}
function call<T extends Named>(value: T): string { return value.name(); }
const kept = new A();
let last = "";
setInterval(() => { kept.mask(); const s = call(kept) + "," + call(new A()); if (s !== last) { last = s; console.error("probe=" + s + ";"); } }, 10);
`;

// The first output follows a cold dev build, which shares the cores with every other suite (driver-watch-e2e COLD_START_MS).
const COLD_START_MS = 90000;
async function waitFor(get, text, child, ms = 30000) {
  const deadline = performance.now() + ms;
  while (performance.now() < deadline) {
    if (get().includes(text)) return;
    if (child.exitCode !== null || child.signalCode !== null) break;
    await new Promise(r => setTimeout(r, 20));
  }
  throw new Error(`timeout or exit (${child.exitCode ?? child.signalCode}) waiting for ${text}; output:\n${get()}`);
}

test('a type-parameter call reaches a hot-replaced method and an own property a patch adds', { timeout: 240000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'lith-hot-type-param-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'package.json'), '{"name":"hot-type-param","type":"module"}');
  const main = join(dir, 'main.ts');
  writeFileSync(main, source('one'));
  const child = spawn(nativeLith(), ['watch', '--run', main, '--jobs', '2', '--cache-dir', join(dir, 'cache')],
    { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let output = '';
  for (const s of [child.stdout, child.stderr]) s.on('data', b => { output += b; });
  try {
    await waitFor(() => output, 'probe=one,one;', child, COLD_START_MS);
    await waitFor(() => output, '[hot-ready]', child);
    writeFileSync(main, source('two'));
    await waitFor(() => output, 'probe=two,two;', child);
    writeFileSync(main, source('two', 'super.name = (): string => "own";'));
    await waitFor(() => output, 'probe=own,two;', child);
    assert.doesNotMatch(output, /\[hot-(restart|rollback)\]/, 'both edits must apply as hot patches');
  } finally {
    await stopGroup(child);
  }
});
