// `--import`ed into every test process of a gate step. The process Node's runner starts for a planned file does not run the file:
// it starts the same command again in a process group of its own and watches it, because a test process that is blocked (a
// synchronous spawn, a loop) or that a leaked child keeps alive cannot end itself. On exit it writes to LITH_GATE_TEST_COST, for
// test-results.mjs, the CPU time of the file (all processes that were waited for), how busy the machine was meanwhile and, past
// LITH_GATE_TEST_LIMIT_MS, that it was ended.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { constants } from 'node:os';
import { join, relative } from 'node:path';
import { isMainThread } from 'node:worker_threads';
import { childCpuSeconds } from './cost.mjs';
import { machineLoad } from '../lib/machine-load.mjs';

const windows = process.platform === 'win32';
const GRACE_MS = 5000; // SIGTERM lets `lith watch` stop its program and remove its directories

// An exited leader's PID can already have been reused, even while its output pipes are open.
// A live child of this supervisor, an adopted orphan or an inherited watcher mark establishes ownership.
export function ownedGroups(rows, leader, exited, subreaper = false) {
  const tree = new Set(), groups = new Set();
  for (const { pid, parent, marked } of rows) {
    if (marked || (parent === process.pid && (pid === leader ? !exited : subreaper))) tree.add(pid);
  }
  for (let size = -1; size !== tree.size;) {
    size = tree.size;
    for (const { pid, parent, group } of rows) {
      if (tree.has(parent)) tree.add(pid);
      if (tree.has(pid) && group > 1) groups.add(group);
    }
  }
  return groups;
}

/** Whether `groups` have processes and all of them are in exit: no survivors yet, a big one takes the kernel a while to take apart. */
export function onlyEnding(rows, groups) {
  const left = rows.filter(p => groups.has(p.group));
  return left.length > 0 && left.every(p => p.ending);
}

function processes(mark) {
  const mac = process.platform === 'darwin';
  const args = ['-U', String(process.getuid()), ...(mac ? ['-xEww'] : []), '-o', 'pid=,ppid=,pgid=,stat=,' + (mac ? 'command=' : 'vsz=')];
  const ps = spawnSync('ps', args, { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 5000, killSignal: 'SIGKILL' });
  if (ps.status !== 0) throw ps.error ?? Error('ps failed: ' + ps.stderr);
  const rows = [];
  for (const line of ps.stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)/.exec(line);
    if (!m || m[4].startsWith('Z')) continue;
    const pid = Number(m[1]);
    if (pid === ps.pid) continue; // our own transient child, in the gate's process group
    const marked = mac && line.split(/\s+/).includes(mark);
    // A process that is exiting has given up its memory: on macOS its state has an E, and the environment with the mark is gone too.
    rows.push({ pid, parent: Number(m[2]), group: Number(m[3]), marked, ending: mac ? m[4].includes('E') : line.trimEnd().endsWith(' 0') });
  }
  if (!rows.some(p => p.pid === process.pid)) throw Error('incomplete ps output');
  return rows;
}

// Who they are, for the message: names without arguments or environment, which can hold secrets.
function named(pids) {
  const ps = spawnSync('ps', ['-o', 'pid=,ppid=,stat=,comm=', '-p', pids.join()], { encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' });
  const lines = (ps.stdout ?? '').split('\n').map(line => line.trim()).filter(Boolean);
  return lines.join('; ') || `pid ${pids.join()}, gone or unreadable`;
}

const withoutMemory = pid => readFileSync('/proc/' + pid + '/statm', 'utf8').startsWith('0 ');

// A missing or failed ps must not strand even a detached orphan on Linux.
function procRows() {
  const rows = [];
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = readFileSync('/proc/' + entry + '/stat', 'utf8');
      const [state, parent, group] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      if (state !== 'Z') rows.push({ pid: Number(entry), parent: Number(parent), group: Number(group), ending: withoutMemory(entry) });
    } catch {} // ended, or unreadable
  }
  return rows;
}

// The children of this process, as /proc has them. `ending`: its first thread has exited or it has given up its memory, so
// it is on its way out although nothing can reap it yet and a table of live processes need not show it.
function unreaped() {
  const children = [];
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = readFileSync('/proc/' + entry + '/stat', 'utf8'), close = stat.lastIndexOf(')');
      const [state, parent] = stat.slice(close + 2).split(' ');
      if (Number(parent) !== process.pid) continue;
      const ending = state === 'Z' || state === 'X' || withoutMemory(entry);
      children.push({ pid: Number(entry), name: stat.slice(stat.indexOf('(') + 1, close), state, ending });
    } catch {} // ended, or unreadable
  }
  return children;
}

/** Runs this command again as the leader of a new process group, and exits with its result. */
function supervise(file, dir) {
  const { reap, reapOrphans } = process.platform === 'linux' ? createRequire(import.meta.url)(join(dir, 'reaper.node')) : {};
  const limit = Number(process.env.LITH_GATE_TEST_LIMIT_MS), runner = process.ppid, start = performance.now();
  const mark = process.pid + ':' + randomUUID();
  let child, exited = false, ending = false, endedMs, endingBy, leak, cleanup;
  const failed = e => { cleanup ??= e.message; };
  // ps and other helpers run synchronously, so this handler cannot run between their exit and collection.
  const collect = () => {
    if (!reapOrphans || !child?.pid || ending) return;
    try { reapOrphans(child.pid); } catch (e) { failed(e); }
  };
  if (reapOrphans) process.on('SIGCHLD', collect);
  child = spawn(process.execPath, [...process.execArgv, ...process.argv.slice(1)], {
    detached: !windows, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, LITH_GATE_TEST_WATCHER: mark },
  });
  collect();
  const machine = {}; // load and io -> [least, most]
  const look = () => {
    for (const [name, now] of Object.entries(machineLoad())) if (now !== undefined) {
      const [least, most] = machine[name] ?? [now, now];
      machine[name] = [Math.min(least, now), Math.max(most, now)];
    }
  };
  look();
  const exit = code => {
    if (cleanup !== undefined) code ||= 1;
    look();
    const { user, system } = process.cpuUsage();
    const cpuMs = Math.round((user + system) / 1000 + (childCpuSeconds() ?? 0) * 1000);
    const out = join(dir, String(process.pid));
    writeFileSync(out, JSON.stringify({ file, cpuMs, endedMs, leak, cleanup, machine }));
    renameSync(out, out + '.json'); // the reporter may be reading the directory
    process.stdout.write('', () => process.exit(code));
  };
  const end = (code, closed = false) => {
    if (ending) return;
    ending = true;
    clearInterval(watch);
    if (windows) {
      if (!exited) try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
      return exit(code);
    }
    let deadline, psFailed = false;
    const check = (previous, settling = false) => {
      if (reap && exited) {
        try { if (reap()) return exit(code); } catch (e) { failed(e); }
      }
      let rows = [];
      if (!psFailed) {
        try { rows = processes('LITH_GATE_TEST_WATCHER=' + mark); }
        catch (e) { psFailed = true; failed(e); }
      }
      if (psFailed && reap) {
        try { rows = procRows(); } catch (e) { failed(e); }
      }
      const groups = ownedGroups(rows, child.pid, exited, Boolean(reap));
      groups.delete(rows.find(p => p.pid === process.pid)?.group);
      if (onlyEnding(rows, new Set([...previous, ...groups]))) {
        endingBy ??= performance.now() + GRACE_MS;
        if (performance.now() < endingBy) return setTimeout(() => check(previous, settling), 50);
      }
      // The live leader was spawned detached. Its group is known even without a process list.
      if (psFailed && !exited && child.pid > 1) groups.add(child.pid);
      // Children that close on EOF can briefly outlive the file. Confirm the leak before failing it.
      if (settling && groups.size) return setTimeout(() => check(new Set([...previous, ...groups])), 100);
      for (const group of previous) {
        if (!groups.has(group) && rows.some(p => p.group === group)) {
          const members = rows.filter(p => p.group === group).map(p => p.pid);
          const problem = `cannot prove ownership of surviving process group ${group}, left untouched: ${named(members)}`;
          if (closed) leak = leak ? leak + '; ' + problem : problem;
          else console.error(`${file}: ${problem}`);
          code ||= 1;
        }
      }
      if (!groups.size) {
        if (reap && exited) {
          // The last child may have ended during ps. Never report a clean exit with an unaccounted child: one that is
          // ending gets until then to be reaped, one that is alive fails the file.
          try {
            if (!reap()) {
              const children = unreaped();
              endingBy ??= performance.now() + GRACE_MS;
              if (children.every(c => c.ending) && performance.now() < endingBy) return setTimeout(() => check(previous, settling), 50);
              failed(Error('cannot identify surviving test descendants: ' + children.map(c => `${c.pid} ${c.name} ${c.state}`).join(', ')));
            }
          } catch (e) { failed(e); }
        }
        return exit(code);
      }
      const first = deadline === undefined;
      deadline ??= performance.now() + GRACE_MS;
      if (closed && first) {
        leak = (leak ? leak + '; ' : '') + 'surviving test process groups: ' + [...groups].join(', ');
        code ||= 1;
      }
      // Never escalate from an old snapshot. A survivor must still belong to this test.
      const kill = performance.now() >= deadline;
      for (const group of groups) if (kill || first || !previous.has(group)) {
        try { process.kill(-group, kill ? 'SIGKILL' : 'SIGTERM'); }
        catch (e) { if (e.code !== 'ESRCH') failed(e); }
      }
      if (kill && (!reap || performance.now() >= deadline + 1000)) return exit(code);
      setTimeout(() => check(groups), 100);
    };
    check(new Set([child.pid]), closed);
  };
  // The runner may be gone: its broken pipes must not end this process before the group
  for (const stream of [process.stdout, process.stderr]) stream.on('error', () => {});
  child.stdout.pipe(process.stdout);
  child.stderr.pipe(process.stderr);
  child.on('error', e => { console.error(e.message); exit(1); });
  child.on('exit', () => { exited = true; });
  // Keep the watchdog while inherited pipes are open. Independent stdio still needs a survivor check.
  child.on('close', (code, name) => {
    if (ending) return;
    if (name) console.error(`${file} was ended by ${name}`);
    end(code ?? 1, true);
  });
  const watch = setInterval(() => {
    collect(); // A waitable leader may have hidden another exit from SIGCHLD.
    look();
    const ms = Math.round(performance.now() - start);
    if (ms < limit && process.ppid === runner) return;
    endedMs = ms;
    end(1);
  }, Math.min(1000, limit / 10));
  // The new group gets neither the terminal's ^C nor a signal to the gate's own group
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(name, () => { end(128 + constants.signals[name]); });
  return new Promise(() => {});
}

const dir = process.env.LITH_GATE_TEST_COST;
// The runner itself loads this module too, and so does anything a test forks: only a planned file is watched.
const file = process.argv[1] && relative(process.cwd(), process.argv[1]);
if (dir && isMainThread && process.env.NODE_TEST_CONTEXT && !process.env.LITH_GATE_TEST_WATCHER?.startsWith(process.ppid + ':') &&
    JSON.parse(process.env.LITH_GATE_TEST_FILES).includes(file)) await supervise(file, dir);
