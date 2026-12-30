// Runs the Linux cases that need a display server or desktop services one after another and prints one row per case: passed, failed,
// or not run with the reason. real.sh prepares the environment. Exit code 1 when a case fails, or does not run without being listed in
// `expectedNotRun` below: a missing tool must not look like a green run.
import { spawn } from 'node:child_process';
import { globSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { run } from 'node:test';

const lith = resolve(import.meta.dirname, '../..');
const packages = ['bindgen-dbus', 'shortcut', 'notifications', 'clipboard', 'tray', 'keychain', 'picker', 'browser', 'app', 'window', 'share', 'device', 'biometrics',
  'camera', 'bluetooth', 'sensors', 'location', 'passkeys'];
const windowProbe = name => [name, () => command(process.execPath, ['--no-warnings', `tests/lapis-probe/linux-window/${name}.mjs`], /^(PASS|FAIL|NOT RUN)\s+(.*)$/)];
const cargo = (name, ...args) => [name, () => command('cargo', ['test', '--locked', ...args], /^test (.*?) \.\.\. (ok|FAILED|ignored.*)$/)];
const steps = [
  ...packages.map(pkg => [pkg, () => nodeTests(globSync(`packages/${pkg}/test/${pkg === 'bindgen-dbus' ? 'e2e' : 'linux'}*.test.mjs`, { cwd: lith }).sort())]),
  ['picker saved-file', () => nodeTests(['packages/picker/test/saved-file.test.mjs'])],
  ['picker android-document', () => nodeTests(['packages/picker/test/android-document.test.mjs'])], // needs a JDK, no device
  ['bindgen-android input-connection', () => nodeTests(['packages/bindgen-android/test/input-connection.test.mjs'])], // the same
  cargo('lapis-host xkb', '-p', 'lapis-host', '--lib', '--', '--include-ignored', 'xkb'),
  ...['linux_x11', 'linux_x11_fake', 'linux_wayland_window', 'linux_xim', 'linux_clipboard', 'linux_clipboard_wayland', 'linux_scheme', 'linux_scheme_late', 'atspi_daemon'].map(t =>
    cargo('lapis-host ' + t, '-p', 'lapis-host', '--test', t, '--', '--include-ignored', '--test-threads=1')),
  ...['daemon', 'exports', 'fds', 'secret'].map(t => cargo('lith-dbus ' + t, '-p', 'lith-dbus', '--test', t, '--', '--include-ignored', '--test-threads=1')),
];
steps.push(['lapis-kit scroll-window', () => command(process.execPath, ['--no-warnings', 'packages/lapis-kit/test/scroll-window-e2e.mjs'], /^(PASS|FAIL|NOT RUN)\s+(.*)$/)]);
steps.splice(3, 0, windowProbe('xvfb-e2e'), ...['idle-e2e', 'close-e2e', 'typing-e2e', 'rich-e2e'].map(windowProbe));

/** Cases that no machine of ours can run, by step and a part of their name. */
const expectedNotRun = [
  ['shortcut', 'a GlobalShortcuts portal activation'],
  ['location', 'a position fix from GeoClue2'],
];

/** Prints a row at once: a run takes a while. */
function add(rows, ...row) {
  rows.push(row);
  console.log(`--- ${row[0]}: ${row[1]}${row[3] ? " (" + row[3] + ")" : ""}`);
}

/** One row per top-level test of `files`. */
async function nodeTests(files) {
  // a renamed or moved file must not drop its step silently (and `run` without files would discover its own)
  const rows = [];
  if (files.length === 0) { add(rows, "fail", "(no test file)", 0, "no case ran"); return rows; }
  const events = run({ files: files.map(f => join(lith, f)), concurrency: false, cwd: lith,
    execArgv: ['--no-warnings', '--import', join(lith, 'packages/host-node/src/ts-loader.mjs')] });
  events.on('test:stdout', e => process.stdout.write(e.message)).on('test:stderr', e => process.stderr.write(e.message));
  for await (const { type, data } of events) {
    if (type !== 'test:pass' && type !== 'test:fail' || data.nesting !== 0) continue;
    const seconds = data.details.duration_ms / 1000;
    if (type === 'test:fail') { console.error(data.details.error); add(rows, 'fail', data.name, seconds, String(data.details.error?.cause?.message ?? data.details.error).split('\n')[0]); }
    else if (data.skip !== undefined) add(rows, 'not run', data.name, seconds, String(data.skip));
    else add(rows, 'pass', data.name, seconds, '');
  }
  return rows;
}

/** One row per line of the command's output that `row` matches; a command that fails without one is a failed row itself. */
function command(exe, args, row) {
  return new Promise(done => {
    const rows = [], child = spawn(exe, args, { cwd: lith, stdio: ['ignore', 'pipe', 'inherit'] });
    let text = '', last = Date.now();
    child.stdout.setEncoding('utf8').on('data', chunk => {
      process.stdout.write(chunk);
      text += chunk;
      const lines = text.split('\n');
      text = lines.pop();
      for (const line of lines) {
        const m = row.exec(line);
        if (!m) continue;
        const [state, name] = /^(PASS|FAIL|NOT RUN)$/.test(m[1]) ? [m[1], m[2]] : [m[2], m[1]];
        add(rows, /^(PASS|ok)$/.test(state) ? 'pass' : /^(NOT RUN|ignored)/.test(state) ? 'not run' : 'fail', name, (Date.now() - last) / 1000, '');
        last = Date.now();
      }
    });
    child.on('close', code => {
      if (code !== 0 && !rows.some(r => r[0] === 'fail')) add(rows, 'fail', [exe, ...args].join(' '), 0, 'exit ' + code);
      if (rows.length === 0) add(rows, 'fail', [exe, ...args].join(' '), 0, 'no case ran');
      done(rows);
    });
  });
}

const args = process.argv.slice(2), at = args.indexOf('--out');
const out = at < 0 ? undefined : args.splice(at, 2)[1];
const table = [];
for (const [step, cases] of steps) {
  if (args.length > 0 && !args.some(a => step.includes(a))) continue;
  console.log(`\n=== ${step}`);
  for (const row of await cases()) table.push([step, ...row]);
}
const listed = ([step, , name]) => expectedNotRun.some(([s, part]) => s === step && name.includes(part));
const count = state => table.filter(r => r[1] === state).length;
const unexpected = table.filter(r => r[1] === 'not run' && !listed(r));
const text = ['| Step | Case | Result | Seconds | Reason |', '|:--|:--|:--|--:|:--|',
  ...table.map(([step, state, name, seconds, why]) => `| ${[step, name, state, seconds.toFixed(1), why].map(c => String(c).replaceAll('|', '\\|')).join(' | ')} |`),
  '', `${count('pass')} passed, ${count('fail')} failed, ${count('not run')} not run (${unexpected.length} of them unexpectedly)`].join('\n');
console.log('\n' + text);
if (out) writeFileSync(out, text + '\n');
process.exitCode = table.length === 0 || count('fail') > 0 || unexpected.length > 0 ? 1 : 0;
