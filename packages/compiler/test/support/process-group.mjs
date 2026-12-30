// Stopping a `lith watch` / `lith run` a test spawned with `detached: true` (its own process group). Waiting for 'close'
// without a bound turned one leaked program into a 40 minute hang of the whole `node --test` run (the program held the
// pipes, so 'close' never came and the file never ended). A process group that is still alive after the grace period is a
// test FAILURE naming the survivors, after they are killed, never a hang.
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';

// The watch removes its work directories and stops its program in its signal handler, and the checker exits on its own: well under
// a second on an idle box; 15 s leaves room for a loaded one before the survivors count as leaked.
export const STOP_GRACE_MS = 15000;

/** The live members of process group `pgid` (`pid args` lines; an exited one waiting to be reaped is not), empty when none is left. */
export function groupMembers(pgid) {
  // Every process of the box with its whole command line: a loaded one passes the default 1 MiB (spawnSync ps ENOBUFS).
  const lines = execFileSync('ps', ['-eo', 'pid=,pgid=,stat=,args='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n');
  return lines.map((l) => l.trim().split(/\s+/))
    .filter((f) => Number(f[1]) === pgid && !f[2]?.startsWith('Z'))
    .map((f) => `${f[0]} ${f.slice(3).join(' ')}`);
}

/** Polls until process group `pgid` has no live member or `ms` passed; returns the members left (empty when none). */
export async function groupEmptyWithin(pgid, ms) {
  const deadline = performance.now() + ms;
  for (;;) {
    const left = groupMembers(pgid);
    if (left.length === 0 || performance.now() >= deadline) return left;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Waits up to `ms` for the child's 'close' (it exited and every stdio pipe closed); true when it came. */
export function closedWithin(child, ms) {
  const exited = child.exitCode !== null || child.signalCode !== null;
  if (exited && child.stdio.every((s) => s === null || s.destroyed)) return Promise.resolve(true);
  let timer;
  return Promise.race([
    once(child, 'close').then(() => true),
    new Promise((resolve) => { timer = setTimeout(resolve, ms, false); }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Sends `signal` to the child's process group and waits for 'close' and for the group to empty. Throws (after SIGKILL to
 * the group) when either is still pending after `graceMs`.
 */
export async function stopGroup(child, { signal = 'SIGTERM', graceMs = STOP_GRACE_MS } = {}) {
  const pgid = child.pid;
  try { process.kill(-pgid, signal); } catch {}
  const started = performance.now();
  const closed = await closedWithin(child, graceMs);
  // A member that got the signal may still be on its way out (the checker shuts down on its own): it gets the rest of the grace
  const left = await groupEmptyWithin(pgid, Math.max(0, graceMs - (performance.now() - started)));
  if (closed && left.length === 0) return;
  try { process.kill(-pgid, 'SIGKILL'); } catch {}
  await closedWithin(child, graceMs);
  throw new Error(`process group ${pgid} ${closed ? 'closed but kept members' : "never closed"} ${graceMs} ms after ${signal}:\n${left.join('\n')}`);
}

/**
 * `await using _ = stopping(child)` stops the group where the block ends. In a `finally` an error of stopping takes the place of the one
 * that ended the block, and the report then says nothing of what went wrong first; this way it has both.
 */
export const stopping = child => ({ [Symbol.asyncDispose]: () => stopGroup(child) });
