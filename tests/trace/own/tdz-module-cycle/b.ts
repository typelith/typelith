// initialized first: neither a nor c is initialized. a's function declarations are already callable, but the c.X and a.K they read are still in TDZ.
import { readX, readK, lazyX } from "./a.js";

export function report(tag: string, f: () => unknown): void {
  try {
    console.log(tag, f());
  } catch (e) {
    console.log(tag, e instanceof ReferenceError ? "ReferenceError" : "other", (e as Error).message);
  }
}

const hooks: (() => number)[] = [];
export function addHook(f: () => number): void { hooks.push(f); }
export function runHooks(tag: string): void {
  for (const f of hooks) report(tag, f);
}

report("b: readX", () => readX());
report("b: readK", () => readK());
addHook(() => readK());
// called only after everything is initialized
export const fromB = (): number => lazyX();
export const B = 7;
