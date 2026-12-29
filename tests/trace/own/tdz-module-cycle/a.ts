// initialized third: the c it imports (and the b that c imports) are initialized first.
import { X } from "./c.js";
import { B } from "./b.js";

export function readX(): number { return X; }
export function lazyX(): number { return X + B; }
export const K = 5;
export function readK(): number { return K; }
// a hot loop reading c's constant after initialization
export function sumX(n: number): number {
  let s = 0;
  for (let i = 0; i < n; i++) s += (i % X) + K;
  return s;
}
