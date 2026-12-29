// The stdout reporter of every Node test step of tools/gates.mjs. Node emits a separate summary for each isolated test file:
//   RESULT {"file":…,"success":…,"ms":<wall of the file>,"tests":…,"passed":…,…}     one line per planned file, as it ends
//   NOT-RUN <kind> <skipped>/<tests> <file>: <reason>        a file with skips (test-skips.mjs); "all" when nothing in it ran
//   PROBLEM <file>: …                                        a skip nobody accounts for, a planned file without a result
//   RED <kind> <file> "<test>" <wall> s [load <least>-<most>, io <least>-<most> %]: <first line of the error>     test-reds.mjs has the kinds
//   SLOWEST <wall> s  cpu <self + children> s  <file>        the slowest files, after the last one
//   FILES {"files":…,"ms":<sum of walls>,"cpuMs":<sum of CPU>,"notRun":{"files":…,"platform":…,"environment":…,"browser":…,"benchmark":…},"problems":…,"reds":{<kind>:…}}
// CPU comes from test-process.mjs, which each test process loads (LITH_GATE_TEST_COST names the directory).
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { redOf } from './test-reds.mjs';
import { emptyNotRun, skipKind } from './test-skips.mjs';

const SLOWEST = 20;

const OUTPUT_TAIL = 2000;

function processes(dir) {
  if (!dir) return [];
  return readdirSync(dir).filter(name => name.endsWith('.json')).map(name => JSON.parse(readFileSync(join(dir, name), 'utf8')));
}

export default async function* report(events) {
  const pending = new Set(JSON.parse(process.env.LITH_GATE_TEST_FILES));
  const rows = [];
  const skips = new Map(); // file -> [{ name, reason }]
  const running = new Map(); // file -> the names of its tests that started and did not end
  const output = new Map(); // file -> the end of what it printed
  const failures = new Map(); // file -> [{ kind, name, ms, text }]
  const unsuccessful = new Map(); // file -> ms
  const reds = {};
  const notRun = emptyNotRun();
  let problems = 0;
  const red = (file, machine, { kind, name, ms, text }) => {
    reds[kind] = (reds[kind] ?? 0) + 1;
    const range = (what, unit) => machine?.[what] ? [what + ' ' + machine[what].map(n => n.toFixed(0)).join('-') + unit] : [];
    return `RED ${kind} ${file} "${name}" ${(ms / 1000).toFixed(1)} s [${[...range('load', ''), ...range('io', ' %')].join(', ')}]: ${text}\n`;
  };
  for await (const { type, data } of events) {
    if (!data.file) continue;
    // `file` is where the test is written, which may be a helper that several files share
    const file = relative(process.cwd(), data.entryFile ?? data.file);
    if (type === 'test:dequeue') running.set(file, [...running.get(file) ?? [], data.name]);
    if (type === 'test:complete' && running.get(file)?.includes(data.name)) running.set(file, running.get(file).toSpliced(running.get(file).lastIndexOf(data.name), 1));
    if (type === 'test:stdout' || type === 'test:stderr') output.set(file, ((output.get(file) ?? '') + data.message).slice(-OUTPUT_TAIL));
    if (type === 'test:pass' && data.skip !== undefined && data.skip !== false) {
      if (!skips.has(file)) skips.set(file, []);
      skips.get(file).push({ name: data.name, reason: data.skip });
    }
    if (type === 'test:fail') {
      // The file itself failed though no test in it did: it ended with a code or by a signal
      const crashed = resolve(data.name) === data.file && data.details.error.failureType === 'testCodeFailure';
      const said = output.get(file)?.trim().split('\n').at(-1);
      const what = crashed ? { kind: 'crash', text: said ?? data.details.error.message } : redOf(data.details.error);
      if (what) failures.set(file, [...failures.get(file) ?? [], { ...what, name: crashed ? '(the file)' : data.name, ms: data.details.duration_ms }]);
    }
    if (type !== 'test:summary') continue;
    const found = [];
    if (!pending.delete(file)) found.push('not planned, or reported twice');
    const { counts } = data;
    const ms = Math.round(data.duration_ms);
    rows.push({ file, ms });
    if (!data.success) unsuccessful.set(file, ms);
    const skipped = skips.get(file) ?? [];
    if (!counts.tests && !skipped.length) found.push('no test ran in it');
    if (counts.todo) found.push(`${counts.todo} TODO tests`);
    if (counts.skipped > skipped.length) found.push('missing skip reasons');
    for (const { name, reason } of skipped) {
      const kind = skipKind(reason);
      if (kind) notRun[kind]++;
      else found.push(`"${name}" was skipped and should have run here: ${reason}`);
    }
    yield 'RESULT ' + JSON.stringify({ file, success: data.success && !found.length, ms, ...counts }) + '\n';
    if (skipped.length > 0) {
      const all = counts.tests === counts.skipped;
      if (all) notRun.files++;
      const kinds = [...new Set(skipped.map(s => skipKind(s.reason) ?? 'unaccounted'))].join('+');
      yield `NOT-RUN ${kinds} ${all ? 'all' : counts.skipped}/${counts.tests} ${file}: ${[...new Set(skipped.map(s => s.reason))].join(' | ')}\n`;
    }
    problems += found.length;
    for (const problem of found) yield `PROBLEM ${file}: ${problem}\n`;
  }
  // Node reports nothing for a file that defines no test, or that ends before its tests run.
  const ended = processes(process.env.LITH_GATE_TEST_COST);
  const late = ended.filter(p => p.endedMs !== undefined);
  // Only now: what a file's process writes about the machine can come after the summary of the file
  for (const file of new Set([...unsuccessful.keys(), ...failures.keys()])) {
    const { machine, endedMs, leak } = ended.find(p => p.file === file) ?? {};
    const crash = { kind: 'crash', name: '(the file)', ms: unsuccessful.get(file), text: 'it ended without a failed test' };
    for (const what of failures.get(file) ?? [crash]) if (what.kind !== 'crash' || (endedMs === undefined && !leak)) yield red(file, machine, what);
  }
  for (const { file, cleanup } of ended) if (cleanup) {
    problems++;
    yield 'PROBLEM ' + file + ': cleanup: ' + cleanup + '\n';
  }
  // A file can have sent a successful test summary before its supervisor found detached children.
  for (const { file, leak, machine } of ended) if (leak) {
    problems++;
    yield red(file, machine, { kind: 'not-ended', name: '(the file)', ms: rows.find(r => r.file === file)?.ms ?? 0, text: leak });
    yield `PROBLEM ${file}: ${leak}\n`;
  }
  for (const { file, endedMs, machine } of late) {
    pending.delete(file);
    yield red(file, machine, { kind: 'not-ended', name: running.get(file)?.at(-1) ?? '(the file)', ms: endedMs, text: 'the file ran past the limit of the gate' });
    yield `PROBLEM ${file}: ended after ${(endedMs / 1000).toFixed(1)} s (limit ${process.env.LITH_GATE_TEST_LIMIT_MS / 1000} s); ` +
      `running: ${running.get(file)?.join(' > ') || 'no test it told of'}; last output:\n${output.get(file) ?? '(none)'}\n`;
  }
  problems += late.length + pending.size;
  for (const file of pending) yield `PROBLEM ${file}: no test ran in it\n`;
  if (rows.length > 0) {
    const cpu = new Map(ended.map(p => [p.file, p.cpuMs]));
    const seconds = ms => ms === undefined ? '?' : (ms / 1000).toFixed(1);
    for (const { file, ms } of rows.toSorted((a, b) => b.ms - a.ms).slice(0, SLOWEST))
      yield `SLOWEST ${seconds(ms)} s  cpu ${seconds(cpu.get(file))} s  ${file}\n`;
    yield 'FILES ' + JSON.stringify({ files: rows.length, ms: rows.reduce((n, r) => n + r.ms, 0),
      cpuMs: rows.reduce((n, r) => n + (cpu.get(r.file) ?? 0), 0), notRun, problems, reds }) + '\n';
  }
  if (problems) process.exitCode = 1; // A direct run has no parent to check the verdict.
  // The verdict, for runNodeFiles (node-files.mjs) in this process's parent. Without it the step fails.
  if (process.env.LITH_GATE_TEST_COST)
    writeFileSync(join(process.env.LITH_GATE_TEST_COST, 'summary'), JSON.stringify({ ms: Object.fromEntries(rows.map(r => [r.file, r.ms])), notRun, failed: unsuccessful.size, problems, reds }));
}
