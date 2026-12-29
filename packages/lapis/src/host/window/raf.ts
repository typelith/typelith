// requestAnimationFrame / cancelAnimationFrame, scheduled by lapis's own frame loop.
// - With a running UI (after run, before stop): callbacks run at frame start (after compositor events, IO and images, before layout), in one batch, with the frame time
//   (app.time: accumulated dt in step mode, reproducible); signals written in a callback take effect in the same frame's layout and transaction (frameOf in app.ts).
// - Without a UI: the first request arms a 16 ms timer that runs all callbacks queued by then with performance.now() (one time for the whole batch); queued callbacks keep
//   the program alive (like a pending timer).
// - As in HTML: each run takes the batch queued at its start (callbacks requested inside go to the next frame); cancelling one that has not run (including a later one of the same batch) stops it; handles count up from 1.
//   Each callback's exception is caught separately (callbacks.ts) and the rest of the batch still runs.
// The lith runtime has no global requestAnimationFrame: lapis programs use this one. Callbacks do not carry the async context of the request
// (code in a package cannot reach that hook). Node runs this same managed code.

import { getNativeSession } from "../native/native.js";
import { guard, type CallbackOwner } from "../../runtime/callbacks.js";
import { currentOwner } from "../../signals/core.js";
type FrameCallback = ((time: number) => void) | null;

export class RafState {
  time = 0;
  ids: number[] = [];
  cbs: FrameCallback[] = [];
  owners: CallbackOwner[] = [];
  // the batch currently running (cancel must be able to stop later entries of it)
  runIds: number[] | null = null;
  runCbs: FrameCallback[] | null = null;
  next = 1;
  timer = 0;
  driven = false;
}

function clock(): RafState {
  const owner = getNativeSession();
  if (!owner.frames) owner.frames = new RafState();
  return owner.frames;
}
/** The same clock as requestAnimationFrame, including deterministic app.frame(). */
export function frameNow(): number {
  const raf = clock(); return raf.driven ? raf.time : performance.now(); }
export function setFrameTime(time: number): void {
  const raf = clock(); raf.time = time; }

export function requestAnimationFrame(callback: (time: number) => void): number {
  const raf = clock();
  if (typeof callback !== "function") throw new TypeError("requestAnimationFrame: the callback must be a function");
  const id = raf.next++;
  raf.ids.push(id);
  raf.cbs.push(callback);
  raf.owners.push(currentOwner());
  if (raf.driven) getNativeSession().requestFrame();
  else if (raf.timer === 0) raf.timer = setTimeout(timerFired, 16);
  return id;
}

function cancelIn(ids: number[] | null, cbs: FrameCallback[] | null, handle: number): void {
  if (ids === null || cbs === null) return;
  for (let i = 0; i < ids.length; i++) {
    if (ids[i] === handle) {
      cbs[i] = null;
      return;
    }
  }
}

export function cancelAnimationFrame(handle: number): void {
  const raf = clock();
  cancelIn(raf.ids, raf.cbs, handle);
  cancelIn(raf.runIds, raf.runCbs, handle);
}

function timerFired(): void {
  const raf = clock();
  raf.timer = 0;
  runAnimationFrames(performance.now());
}

/** Whether there are queued (not cancelled) callbacks. */
export function animationFramesPending(): boolean {
  const raf = clock();
  for (let i = 0; i < raf.cbs.length; i++) if (raf.cbs[i] !== null) return true;
  return false;
}

/** Runs the batch currently queued (at frame start; called by the frame loop or the timer). */
export function runAnimationFrames(time: number, shouldContinue?: () => boolean): void {
  const session = getNativeSession();
  const raf = clock();
  setFrameTime(time);
  if (raf.ids.length === 0) return;
  const ids = raf.ids;
  const cbs = raf.cbs;
  const owners = raf.owners;
  raf.ids = [];
  raf.cbs = [];
  raf.owners = [];
  raf.runIds = ids;
  raf.runCbs = cbs;
  try {
    for (let i = 0; i < cbs.length; i++) {
      if (session.disposed || getNativeSession() !== session || (shouldContinue !== undefined && !shouldContinue())) {
        if (!session.disposed) {
          const remIds: number[] = [], remCbs: FrameCallback[] = [], remOwners: CallbackOwner[] = [];
          for (let j = i; j < cbs.length; j++) {
            if (cbs[j] !== null && cbs[j] !== undefined) {
              remIds.push(ids[j]!);
              remCbs.push(cbs[j]!);
              remOwners.push(owners[j]!);
            }
          }
          if (remIds.length > 0) {
            raf.ids = remIds.concat(raf.ids);
            raf.cbs = remCbs.concat(raf.cbs);
            raf.owners = remOwners.concat(raf.owners);
            if (!raf.driven && raf.timer === 0) raf.timer = setTimeout(timerFired, 16);
          }
        }
        break;
      }
      const cb = cbs[i];
      if (cb === null || cb === undefined) continue;
      cbs[i] = null;
      guard(() => cb(time), owners[i]);
    }
  } finally {
    raf.runIds = null;
    raf.runCbs = null;
  }
}

/** run (on) / stop (off): no timer while the UI drives frames; callbacks still queued at stop go back to the timer. */
export function driveAnimationFrames(on: boolean): void {
  const raf = clock();
  raf.driven = on;
  if (on) raf.time = 0;
  if (on) {
    if (raf.timer !== 0) {
      clearTimeout(raf.timer);
      raf.timer = 0;
    }
  } else if (raf.timer === 0 && animationFramesPending()) raf.timer = setTimeout(timerFired, 16);
}
