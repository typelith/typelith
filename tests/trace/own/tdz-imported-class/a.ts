import { later, probe, Sub } from "./b.js";
export interface Shape { v: number }
export class A { static s = "static"; static m() { return "m"; } v = 1; }
export class Only { static readonly n = 3; }
export const Expr = class { w = 2; };
export function make() { return new A(); }
console.log(probe);
console.log(later(), Sub.of().v, new Sub() instanceof Sub);
