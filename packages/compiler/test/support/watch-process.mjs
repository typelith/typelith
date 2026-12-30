// A real `lith watch --run` and what the driver-watch-*-e2e tests wait for in its output.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { nativeLith } from '../../../../tools/lib/native-lith.mjs';
import { stopGroup } from './process-group.mjs';

export const LITH = fileURLToPath(new URL('../../../../', import.meta.url));

// These scenarios test live edits, not cold compilation. Reuse immutable build artifacts within a test file while each watch has
// a fresh project, process and isolate.
let cache;
after(() => { if (cache !== undefined) rmSync(cache, { recursive: true, force: true }); });
export const watchCache = () => cache ??= mkdtempSync(join(tmpdir(), 'lith-watch-suite-'));

// Its own package: without one, a package.json above the temporary directory makes every such test the same project, and a
// project has one watch at a time (<project>/.lith/dev.lock).
// The path leads through a link, as every temporary directory of macOS does (/var is /private/var): the system reports real paths.
export function watchDir(t, prefix) {
  const real = mkdtempSync(join(tmpdir(), prefix)), dir = real + '-link';
  symlinkSync(real, dir, 'junction');
  t.after(() => { for (const path of [dir, real]) rmSync(path, { recursive: true, force: true }); });
  writeFileSync(join(dir, 'package.json'), '{"name":"watch-test","type":"module"}');
  return dir;
}

export function spawnWatch(src, cache, extraArgs = [], { env = {} } = {}) {
  const child = spawn(nativeLith(), ['watch', '--run', src, '--jobs', '2', '--cache-dir', cache, ...extraArgs],
    { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let stderr = '';
  let stdout = '';
  child.stderr.on('data', (b) => { stderr += b; });
  child.stdout.on('data', (b) => { stdout += b; });
  const stop = () => stopGroup(child);
  return { child, getStderr: () => stderr, getStdout: () => stdout, [Symbol.asyncDispose]: stop };
}

// The first output of a `lith watch --run` comes after a cold dev build (std closure, two compiler workers, fresh cache), which is
// CPU-bound: under a full `node --test packages/compiler/test/` run it shares the cores with every other suite and has taken more
// than the 30 s an edit gets (seen on a loaded machine). Only that first wait gets this budget; every edit / hot-reload wait keeps
// the 30 s default, and each test's own timeout grows by the same amount, so a hang still fails.
export const COLD_START_MS = 180000;
export async function waitForMatch(getter, regex, timeoutMs = 30000) {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    const text = getter();
    if (regex.test(text)) return text;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`timeout waiting for ${regex}; output was:\n${getter()}`);
}
