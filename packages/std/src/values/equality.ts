import { valueSameValueZero } from "lith:internal:runtime";
// `===` on the uniform (`unknown`) representation is the emitter's inline compare + the runtime's strict-equals.

export function __strictEquals(a: unknown, b: unknown): boolean {
  return a === b;
}

// SameValueZero is the runtime's (lithrt_value_same_value_zero: Map / Set keys use the same comparison).
export function __sameValueZero(a: unknown, b: unknown): boolean {
  return valueSameValueZero(a, b);
}
