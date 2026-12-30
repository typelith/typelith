/**
 * The app's callbacks (listeners, animation frames, menus, window lifecycle, sizes, gestures) each catch for themselves, so one that
 * throws neither closes the window nor stops the others: the error goes to the `onError` of the scope that registered it (not to an
 * ErrorBoundary, which replaces content only for errors of rendering, effects and computeds), else to `console.error`.
 */
import { callbackFailed, currentOwner } from '../signals/core.js';

export type CallbackOwner = ReturnType<typeof currentOwner>;
let held: unknown[] | undefined;
/** How often an error of each place has been printed: a callback that fails every frame prints at the 1st, 10th, 100th … time. */
const printed = new Map<string, number>();

function failed(error: unknown, owner: CallbackOwner): void {
  try { callbackFailed(owner, error); return; }
  catch (failure) {
    if (held !== undefined) { held.push(failure); return; }
    // `stack` tells failures with the same message in different callbacks apart
    const key = (failure instanceof Error ? failure.stack : undefined) ?? String(failure);
    const count = (printed.get(key) ?? 0) + 1;
    if (printed.size >= 256) printed.clear();
    printed.set(key, count);
    let next = 1;
    while (next < count) next *= 10;
    if (count === next) console.error(failure, count === 1 ? '' : `(${count} times)`);
  }
}

export function guard(run: () => void, owner: CallbackOwner = undefined): void {
  try { run(); } catch (error) { failed(error, owner); }
}

/** For a host that a test drives by steps: what no `onError` took is thrown to whoever made the step, once all callbacks have run. */
export function holding<T>(run: () => T): T {
  if (held !== undefined) return run();
  const errors: unknown[] = [];
  held = errors;
  let result: T;
  try { result = run(); } finally { held = undefined; }
  if (errors.length > 0) throw errors[0];
  return result;
}
