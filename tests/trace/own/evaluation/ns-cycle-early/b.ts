import * as A from "./main.js";
const ref = A;
export function classType(): string {
  try { return typeof ref.C; } catch (e) { return e instanceof ReferenceError ? "early" : "unexpected"; }
}
type Names = "x" | "z";
export function read(name: Names): string {
  try { return name === "x" ? String(ref.x) : ref.z.join(); } catch (e) { return (e as Error).name; }
}
export function keys(): string { return "x" in ref ? ref.early() : "no x"; }
export function later(): string { const { early } = ref; return early(); }
export function same(ns: typeof A): boolean { return ns === ref && ns === A; }
