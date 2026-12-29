// test262 harness (assert.js + sta.js + compareArray.js) rewritten in the Typelith subset.
// Derived from tc39/test262 harness/assert.js and harness/sta.js,
// Copyright (C) 2017 Ecma International. All rights reserved. BSD 3-Clause licence
// (tools/ext-select/LICENSE). Prepended to every converted test by tools/ext-select/harness-convert.mjs.
//
// Differences from the JavaScript harness (the converter rewrites the call sites):
//   assert(cond, msg)              -> assert.isTrue(cond, msg)
//   assert.throws(TypeError, f, m) -> assert.throws($TypeError, f, m) where $TypeError is an
//                                     ErrorMatcher emitted by the converter (classes cannot be
//                                     passed as values in the subset); `is` is an instanceof test,
//                                     `name` (when not null) must equal the error's name, which
//                                     stands in for test262's exact `thrown.constructor` check.

class Test262Error extends Error {
  constructor(message?: string) {
    super(message ?? "");
    this.name = "Test262Error";
  }
  static thrower(message?: string): never {
    throw new Test262Error(message);
  }
}

type ErrorMatcher = { name: string | null; is: (e: unknown) => boolean };

function $isSameValue(a: unknown, b: unknown): boolean {
  if (a === b) {
    // +0 vs -0
    if (typeof a === "number" && typeof b === "number" && a === 0) return 1 / a === 1 / b;
    return true;
  }
  // NaN vs NaN
  if (typeof a === "number" && typeof b === "number") return a !== a && b !== b;
  return false;
}

function $formatValue(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return value === 0 && 1 / value === -Infinity ? "-0" : String(value);
  if (typeof value === "boolean" || value === undefined || value === null) return String(value);
  if (Array.isArray(value)) return "[" + value.map((x: unknown): string => $formatValue(x)).join(", ") + "]";
  if (value instanceof Error) return value.name + ": " + value.message;
  if (typeof value === "function") return "function";
  return "object";
}

function $prefixed(message: string | undefined): string {
  return message === undefined ? "" : message + " ";
}

function compareArray(a: readonly unknown[], b: readonly unknown[]): boolean {
  if (b.length !== a.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!$isSameValue(b[i], a[i])) return false;
  }
  return true;
}

const assert = {
  isTrue(mustBeTrue: unknown, message?: string): void {
    if (mustBeTrue === true) return;
    throw new Test262Error(message ?? "Expected true but got " + $formatValue(mustBeTrue));
  },
  sameValue(actual: unknown, expected: unknown, message?: string): void {
    if ($isSameValue(actual, expected)) return;
    throw new Test262Error(
      $prefixed(message) + "Expected SameValue(«" + $formatValue(actual) + "», «" + $formatValue(expected) + "») to be true",
    );
  },
  notSameValue(actual: unknown, unexpected: unknown, message?: string): void {
    if (!$isSameValue(actual, unexpected)) return;
    throw new Test262Error(
      $prefixed(message) + "Expected SameValue(«" + $formatValue(actual) + "», «" + $formatValue(unexpected) + "») to be false",
    );
  },
  throws(expected: ErrorMatcher, func: () => unknown, message?: string): void {
    const what = expected.name ?? "error";
    try {
      func();
    } catch (thrown) {
      if (typeof thrown !== "object" || thrown === null) {
        throw new Test262Error($prefixed(message) + "Thrown value was not an object!");
      }
      if (!expected.is(thrown)) {
        throw new Test262Error($prefixed(message) + "Expected a " + what + " but got a " + $formatValue(thrown));
      }
      if (expected.name !== null && thrown instanceof Error && thrown.name !== expected.name) {
        throw new Test262Error($prefixed(message) + "Expected a " + what + " but got a " + thrown.name);
      }
      return;
    }
    throw new Test262Error($prefixed(message) + "Expected a " + what + " to be thrown but no exception was thrown at all");
  },
  compareArray(actual: readonly unknown[], expected: readonly unknown[], message?: string): void {
    if (compareArray(actual, expected)) return;
    throw new Test262Error(
      "Actual " + $formatValue(actual) + " and expected " + $formatValue(expected) + " should have the same contents. " + (message ?? ""),
    );
  },
};
