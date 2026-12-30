import { A, Expr, Only, make, type Shape } from "./a.js";
import { Renamed } from "./again.js";
function attempt(name: string, f: () => unknown): string {
  try { return `${name}: ${String(f())}`; } catch (e) { return `${name}: ${(e as Error).name} ${(e as Error).message}`; }
}
const uses: [string, () => unknown][] = [
  ["static", () => A.s],
  ["method", () => A.m()],
  ["new", () => new A().v],
  ["instanceof", () => ({} as object) instanceof A],
  ["value", () => { const C: new () => Shape = A; return typeof C; }],
  ["constant", () => Only.n],
  ["class expression", () => new Expr().w],
];
export const probe = [...uses.map(([name, f]) => attempt(name, f)), attempt("function", () => make.name),
  attempt("re-export", () => new Renamed().v).split(":")[1]!.split(" ")[1]].join("\n");
export function later() { return [...uses.map(([, f]) => String(f())), new Renamed().v].join(); }
export class Sub { static of = () => new A(); }
