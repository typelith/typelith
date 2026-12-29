// lith:process setUncaughtExceptionCaptureCallback: as Node 26.12.1 (a second one throws; without one the program ends).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { caseBinary } from "../../compiler/test/support/case-binary.mjs";

describe("lith:process uncaught exceptions", () => {
  const cases = caseBinary({ fallback: `
import { setUncaughtExceptionCaptureCallback as capture, setUncaughtExceptionFallback as fallback } from "lith:process";
export function run() {
  fallback(e => console.log("fallback " + (e as Error).message));
  setTimeout(() => { throw new Error("one"); }, 1);
  setTimeout(() => { capture(e => console.log("caught " + (e as Error).message)); throw new Error("two"); }, 10);
  setTimeout(() => { capture(null); throw new Error("three"); }, 20);
  setTimeout(() => { fallback(null); throw new Error("last"); }, 30);
}
`, capture: `
import { setUncaughtExceptionCaptureCallback as capture, hasUncaughtExceptionCaptureCallback as has } from "lith:process";
export function run() {
  const take = (e: unknown): void => console.log("caught " + (e as Error).message);
  capture(take);
  console.log(has());
  try { capture(take); } catch (e) { console.log((e as { code?: string }).code); }
  queueMicrotask(() => { throw new Error("microtask"); });
  queueMicrotask(() => console.log("next"));
  Promise.reject(new Error("rejected"));
  setTimeout(() => { throw new Error("timer"); }, 1);
  setTimeout(() => { capture(null); console.log(has()); throw new Error("last"); }, 20);
}
` });
  it("takes what nothing caught until it is removed", () => {
    const done = cases.spawn("capture");
    assert.equal(done.stdout, "true\nERR_UNCAUGHT_EXCEPTION_CAPTURE_ALREADY_SET\ncaught microtask\nnext\ncaught rejected\ncaught timer\nfalse\n");
    assert.notEqual(done.status, 0);
    assert.match(done.stderr, /last/);
  });
  it("goes to the fallback of the host where the program has no callback", () => {
    const done = cases.spawn("fallback");
    assert.equal(done.stdout, "fallback one\ncaught two\nfallback three\n");
    assert.notEqual(done.status, 0);
    assert.match(done.stderr, /last/);
  });
});
