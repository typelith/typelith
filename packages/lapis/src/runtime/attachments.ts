import { defer, Scope } from '../signals/index.js';
import type { Element } from '../dom/dom-types.js';
export type Attachment<E extends Element = Element> = (element: E) => void;
export interface ExitOptions { onDone?: () => void; onCancel?: () => void }
interface Hook { begin(): void | PromiseLike<void>; cancel(): void }
const hooks = new WeakMap<Element, Set<Hook>>();
export function beginExit(element: Element, waits: Promise<void>[]): void {
  hooks.get(element)?.forEach(hook => {
    try { const wait = hook.begin(); if (wait) waits.push(Promise.resolve(wait)); }
    catch (error) { waits.push(Promise.reject(error)); }
  });
}
export function cancelExit(element: Element): void { hooks.get(element)?.forEach(hook => hook.cancel()); }
export function exit<E extends Element>(fn: (element: E) => void | PromiseLike<void>, options?: ExitOptions): Attachment<E> {
  return element => {
    const owner = Scope.current();
    const list = hooks.get(element) ?? new Set<Hook>();
    hooks.set(element,list);
    let generation = 0, started = false;
    // A failed exit also belongs to the disposal tree. Keep its original promise
    // so parent disposal can observe it without starting the animation twice.
    let completion: Promise<void> | undefined;
    const hook: Hook = {
      begin() {
        for (let current = owner; current; current = current.parent) if (skipped.has(current)) return;
        started = true;
        const ticket = ++generation;
        const result = fn(element);
        const done = () => { if (ticket === generation) options?.onDone?.(); };
        if (result) return completion = Promise.resolve(result).then(done);
        done(); return undefined;
      },
      cancel() { if (started) { started = false; completion = undefined; ++generation; options?.onCancel?.(); } }
    };
    list.add(hook);
    defer(() => { list.delete(hook); return started ? completion : hook.begin(); });
  };
}

// A virtual row leaving the viewport still runs ordinary cleanup, but never its exit animation.
const skipped = new WeakSet<Scope>();
export function skipExits(owner: Scope): void { skipped.add(owner); }

/** The attachments of a `use` list built from parts: a component's own defaults, the user's `use`, the component's state
 *  layers, in that order (the order is the a11y() layer order: later layers win). */
export function attachments<E extends Element>(...parts: (Attachment<E> | readonly Attachment<E>[] | undefined)[]): readonly Attachment<E>[] {
  const list: Attachment<E>[] = [];
  for (const part of parts) {
    if (part === undefined) continue;
    if (typeof part === 'function') list.push(part); else for (const attach of part) list.push(attach);
  }
  return list;
}

/** An attachment's scope is going away with its element (an owner above it is disposed), not because its `use` list reran: the element's
 *  attributes are not restored then (they leave with the node). */
export function leaving(scope: Scope | undefined): boolean {
  for (let s = scope === undefined ? undefined : scope.parent; s !== undefined; s = s.parent) if (s.disposed) return true;
  return false;
}
