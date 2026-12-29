import * as barrel from "./barrel.js";
export function isBarrel(ns: unknown): boolean { return ns === barrel; }
export const v = 1;
export function twice(n: number): number { return n * 2; }
