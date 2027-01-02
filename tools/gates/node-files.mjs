// Runs Node test files, each in its own process, for tools/gates.mjs and tools/inspector/inspector-e2e.mjs.
//   runNodeFiles(root, files, { workers, env, limitMs }) -> { status, error, notRun, reds }
// The slowest files start first: by the previous run (out/gate-times.json, kept per checkout), else by the times committed for
// the shards (tools/gates/test-times.json), so that a new checkout does so too. A file without a record goes before them,
// so that no long file is left to run alone at the end. The order never decides which files run: every
// planned file must report, and the verdict of test-results.mjs must arrive.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, normalize, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { writeFileAtomicSync } from '../../packages/host-node/src/atomic-file.mjs';

const self = fileURLToPath(import.meta.url);
// A file that takes longer is ended, with every process it started, and fails; the others go on. It only stops a hang, so it is far
// above any real time: the slowest file took 671 s (e2e-plugin-command: compile cache cold, 20 workers, other lanes
// on the machine), and 935 s before the files over 600 s were split or shared their builds.
const FILE_LIMIT_MS = 30 * 60_000;

const timesFile = root => join(root, 'out/gate-times.json');

const readJson = file => {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return {}; } // no record, or a cut one: only the order
};

/** What the files of this checkout are ordered by, in milliseconds: its own runs, else the committed seconds. */
export function startTimes(root) {
  const committed = Object.entries(readJson(join(root, 'tools/gates/test-times.json'))).map(([file, s]) => [normalize(file), s * 1000]);
  return { ...Object.fromEntries(committed), ...readJson(timesFile(root)) };
}

export function longestFirst(files, times) {
  return files.toSorted((a, b) => (times[b] ?? Infinity) - (times[a] ?? Infinity) || 0);
}

export function runNodeFiles(root, files, { workers, env = {}, limitMs = FILE_LIMIT_MS, pattern }) {
  if (!files.length) return { status: 1, error: Error('no Node test files selected'), reds: {} };
  using dir = mkdtempDisposableSync(join(tmpdir(), 'gate-cost-'));
  // Once per step, before applying the test environment (which can have an empty PATH).
  if (process.platform === 'linux') {
    const build = spawnSync(process.env.CC ?? 'cc', [
      '-shared', '-fPIC', '-I', resolve(dirname(process.execPath), '../include/node'),
      '-o', join(dir.path, 'reaper.node'), join(import.meta.dirname, 'test-reaper.c'),
    ], { stdio: 'inherit' });
    if (build.status !== 0) return { status: 1, error: build.error ?? Error('cannot build the test subreaper'), reds: {} };
  }
  const times = startTimes(root);
  const r = spawnSync(process.execPath, ['--no-warnings',
    '--import', pathToFileURL(join(root, 'packages/host-node/src/ts-loader.mjs')).href, '--import', pathToFileURL(join(root, 'tools/gates/test-process.mjs')).href,
    self, String(workers), ...(pattern ? [pattern] : [])], { cwd: root, stdio: 'inherit',
    env: { ...process.env, ...env, LITH_GATE_TEST_FILES: JSON.stringify(longestFirst(files.map(normalize), times)), LITH_GATE_TEST_COST: dir.path, LITH_GATE_TEST_LIMIT_MS: String(limitMs) } });
  const summary = join(dir.path, 'summary');
  const { ms = {}, notRun, reds = {}, failed = 0, problems = 1 } = existsSync(summary) ? JSON.parse(readFileSync(summary, 'utf8')) : {};
  mkdirSync(dirname(timesFile(root)), { recursive: true });
  writeFileAtomicSync(timesFile(root), JSON.stringify({ ...readJson(timesFile(root)), ...ms }, null, 1)); // its own runs only
  return { status: r.status === 0 && failed + problems > 0 ? 1 : r.status, error: r.error, notRun, reds };
}

if (import.meta.main) {
  const { run } = await import('node:test');
  const { spec } = await import('node:test/reporters');
  const { default: results } = await import('./test-results.mjs');
  const stream = run({ files: JSON.parse(process.env.LITH_GATE_TEST_FILES).map(file => resolve(file)), concurrency: Number(process.argv[2]),
    testNamePatterns: process.argv[3] });
  stream.on('test:summary', ({ success }) => { if (!success) process.exitCode = 1; });
  for (const [reporter, out] of [[new spec(), process.stderr], [results, process.stdout]]) {
    const report = stream.compose(reporter);
    report.on('error', e => { console.error(e.message); process.exitCode = 1; });
    report.pipe(out);
  }
}
