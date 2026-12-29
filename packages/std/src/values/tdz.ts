// Temporal dead zone checks (packages/compiler/src/fe/passes/t6/t6-tdz.ts).
// Module-level let/const that may be accessed before their declaration ran keep an
// "initialized" flag (a global); function-local ones live in an early box that holds the
// hole value until the declaration runs. Only references the frontend cannot prove safe check.

import { ReferenceError } from "./errors.js";

class TdzHole {}

const HOLE: unknown = new TdzHole();

// Out of line: every check point inlines only the test and a call here (the message and the throw stay cold).
function tdzError(name: string): never {
  throw new ReferenceError("Cannot access '" + name + "' before initialization");
}

/**
 * The value of a local binding before its declaration ran.
 */
export function __rt_tdzHole(): unknown {
  return HOLE;
}

/**
 * A local binding: throws ReferenceError while it holds the hole, else returns the value.
 */
export function __rt_tdzGet(v: unknown, name: string): unknown {
  if (v === HOLE) tdzError(name);
  return v;
}
