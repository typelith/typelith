// 200-function watch latency & structural restarts against the real factory `liblith.a`
// (ZERO fake `hot.o`, ZERO hardcoded `/opt/homebrew` paths, non-flaky under concurrent `node-tests`).
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import { nativeLith } from '../../../tools/lib/native-lith.mjs';
import { stopGroup } from './support/process-group.mjs';

test('200-function watch latency and structural restarts', { timeout: 115000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lith-watch-accept-'));
  const cache = mkdtempSync(join(tmpdir(), 'lith-watch-cache-'));
  const src = join(dir, 'main.ts');
  writeFileSync(join(dir, 'package.json'), '{"name":"watch-bench","type":"module"}');
  const helpers = Array.from({ length: 199 }, (_, i) => `function h${i}() { return ${i}; }`).join('\n');
  const calls = Array.from({ length: 199 }, (_, i) => `h${i}()`).join('+');
  const source = (value, field = '', sig = '') => `${helpers}
class Counter { x = 0; ${field} }
const c = new Counter();
function value(${sig}) { return ${value}; }
let last = -1;
setInterval(() => { const n = value() + c.x;
  if (n !== last) { last = n; console.error('observed=' + n); }
}, 2);
if (${calls} < 0) console.log(0);
`;
  const helperFile = join(dir, 'helper.ts');
  // Module-level mutable `let` in a dynamically imported module: covers the <module_init> mutable-slot hot path.
  writeFileSync(helperFile, 'let seed = 43;\nexport function readNew() { return seed; }\n');
  writeFileSync(src, source(0));

  const env = { ...process.env, LITH_TIMING: '1' };
  const child = spawn(
    nativeLith(),
    ['watch', '--run', src, '--jobs', '4', '--cache-dir', cache],
    { env, stdio: ['ignore', 'pipe', 'pipe'], detached: true },
  );
  let errors = '';
  child.stderr.on('data', (b) => { errors += b; });
  async function* reports(stream) {
    for await (const line of createInterface({ input: stream })) if (line.startsWith('observed=')) yield line;
  }
  const lines = reports(child.stderr);
  const read = async (n) => {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timeout waiting for ${n}: ${errors}`)), n === 0 ? 65000 : 12000);
    });
    const line = await Promise.race([lines.next(), timeout]).finally(() => clearTimeout(timer));
    assert.equal(line.value, `observed=${n}`, errors);
    return `${line.value}\n`;
  };
  try {
    await read(0);
    const deadline = performance.now() + 15000;
    while (!errors.includes('[hot-ready]') && performance.now() < deadline) await new Promise((r) => setTimeout(r, 5));
    assert.match(errors, /\[hot-ready\]/);

    const ms = [];
    let last;
    for (let i = 1; i <= 20; i++) {
      const t0 = performance.now();
      writeFileSync(src, source(i));
      last = await read(i);
      ms.push(performance.now() - t0);
    }
    assert.doesNotMatch(errors, /\[hot-restart\]/);
    const breakdown = [...errors.matchAll(/hot timing: frontend (\d+) plan (\d+) object (\d+) transfer (\d+) apply (\d+)/g)];
    // the breakdown is read from the log: a changed format must not just print nothing
    assert.ok(breakdown.length > 0, 'no "hot timing:" line');
    {
      const sample = breakdown.slice(0, 20);
      const p50Idx = Math.floor((sample.length - 1) / 2);
      const p95Idx = Math.min(sample.length - 1, Math.floor(sample.length * 0.95));
      for (const [i, name] of ['frontend', 'MIR+M5', 'LLVM', 'transfer', 'apply'].entries()) {
        const values = sample.map((m) => Number(m[i + 1])).sort((a, b) => a - b);
        console.log(`${name} p50=${values[p50Idx]}ms p95=${values[p95Idx]}ms`);
      }
    }
    const phases = new Map();
    for (const m of errors.matchAll(/frontend phase ([\w-]+): (\d+)ms/g)) {
      const values = phases.get(m[1]) ?? [];
      values.push(Number(m[2]));
      phases.set(m[1], values);
    }
    assert.ok(phases.size > 0, 'no "frontend phase" line');
    for (const [phase, all] of phases) {
      if (all.length >= 20) {
        const values = all.slice(-20).sort((a, b) => a - b);
        console.log(`frontend ${phase} p50=${values[9]}ms p95=${values[18]}ms`);
      }
    }
    ms.sort((a, b) => a - b);
    console.log(`watch 200 functions; n=20 p50=${ms[9].toFixed(1)}ms p95=${ms[18].toFixed(1)}ms`);

    const coldParity = async (expected) => {
      const cold = spawn(nativeLith(), ['run', src, '--jobs', '4', '--cache-dir', cache], { env, stdio: ['ignore', 'ignore', 'pipe'], detached: true });
      try {
        const report = await reports(cold.stderr).next();
        assert.deepEqual(Buffer.from(`${report.value}\n`), Buffer.from(expected));
      } finally {
        await stopGroup(cold);
      }
    };
    await coldParity(last);

    const extra = (n) => `${source('extra()')}\nfunction extra() { return ${n}; }`;
    writeFileSync(src, extra(31));
    await read(31);
    writeFileSync(src, extra(32));
    await read(32);
    assert.doesNotMatch(errors, /\[hot-restart\]/);

    writeFileSync(src, source('({ hot: 41 }).hot'));
    await read(41);
    // Capturing closure over live unexported `c.x` (exercises cg.imageSlot + newly-TDZ'd global).
    writeFileSync(src, source('(() => c.x + 42)()'));
    await read(42);
    writeFileSync(src, `${source('readNew()')}\nimport { readNew } from "./helper.js";`);
    await read(43);
    writeFileSync(helperFile, 'let seed = 43;\nexport function readNew() { return seed + 1; }\n');
    await read(44);
    await coldParity('observed=44\n');
    writeFileSync(src, source('Math.abs(-45)'));
    await read(45);
    assert.doesNotMatch(errors, /\[hot-restart\]/);

    // Program output may precede the driver's decision for the same revision.
    const waitForDecision = async (offset, code) => {
      const until = performance.now() + 12000;
      const reported = () => errors.slice(offset).split('\n').some(line =>
        line.startsWith('[hot-revision] ') && line.includes('"code":"' + code + '"'));
      while (!reported() && performance.now() < until) await new Promise(r => setTimeout(r, 5));
      assert.ok(reported(), errors.slice(offset));
    };
    const layout = errors.length;
    writeFileSync(src, source('20 + c.y', 'y = 1;'));
    await read(21);
    await waitForDecision(layout, 'HOT_APPLIED');
    assert.doesNotMatch(errors.slice(layout), /\[hot-restart\]/);
    const previous = errors.length;
    writeFileSync(src, source(22, 'y = 1;', 'x = 0'));
    await read(22);
    await waitForDecision(previous, 'HOT_APPLIED');
    assert.doesNotMatch(errors.slice(previous), /\[hot-restart\]/);
    await coldParity('observed=22\n');

    // Private slots have no stable public name for migration across epochs.
    const incompatible = errors.length;
    writeFileSync(src, source(23, 'y = 1; #hidden = 2;', 'x = 0'));
    await waitForDecision(incompatible, 'fields');
    assert.match(errors.slice(incompatible), /\[hot-restart\] class 'Counter'/);
    await read(23);
  } finally {
    await stopGroup(child).finally(() => {
      rmSync(dir, { recursive: true, force: true });
      rmSync(cache, { recursive: true, force: true });
    });
  }
});
