import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assemble } from "./harness-convert.mjs";
import { needsOwnGraph } from "./modules.mjs";
import { oracle } from "./oracle.mjs";

function convert(text, async = false, includes = []) {
  return { ...assemble({ includes, flags: async ? ["async"] : [] }, text), async };
}

async function check(cases, verify) {
  const dir = mkdtempSync(join(tmpdir(), "ext-conversion-"));
  try {
    const refs = await oracle(dir, cases.map((c, i) => [String(i), c]));
    await verify([...refs.values()], dir);
  } finally { rmSync(dir, { recursive: true }); }
}

test("exec preserves empty matches, absent captures and both metadata comparisons", async () => {
  const source = `
var __executed = /(x)?/.exec("");
var __expected = ["", undefined];
__expected.index = 0;
__expected.input = "";
assert.sameValue(__executed instanceof Array, true);
assert.sameValue(__executed.length, __expected.length);
assert.sameValue(__executed.index, __expected.index);
assert.sameValue(__executed.input, __expected.input);
for (var index = 0; index < __expected.length; index++)
  assert.sameValue(__executed[index], __expected[index], "__expected[index]");`;
  const ok = convert(source);
  assert.match(ok.body, /if \(__executed === null\)/);
  assert.match(ok.body, /__executed.index, \$expectedIndex/);
  assert.match(ok.body, /__executed.input, \$expectedInput/);
  assert.match(convert(source + "\ninspect(__expected);").body, /__expected\.index = 0/);
  const second = source.replace("var __executed", "__executed").replace("var __expected", "__expected");
  const repeated = convert(source + second);
  assert.equal(repeated.body.match(/__executed === null/g).length, 2);
  await check([repeated], ([row]) => assert.equal(row.error, ""));
  await check([ok, ...[["(x)?", "(x)"], ["index = 0", "index = 1"], ['input = ""', 'input = "x"'],
    ["undefined", '"x"']].map(([from, to]) => convert(source.replace(from, to)))], ([pass, ...fail]) => {
    assert.equal(pass.error, "");
    for (const row of fail) assert.match(row.error, /Test262Error/);
  });
});

test("only compatible array call sites supply callback parameter types", () => {
  const fn = "function callbackfn(x, i, a) { return x === a[i]; } ";
  assert.match(convert(fn + "var a = [1]; a.every(callbackfn);").body, /x: number, i: number, a: number\[\]/);
  assert.match(convert(fn + '["a"].some(callbackfn);').body, /x: string, i: number, a: string\[\]/);
  assert.match(convert("function sum(a,x,i,v){return a+x} [1].reduce(sum, 0);").body, /a: number,x: number,i: number,v: number\[\]/);
  for (const call of ["foo.map(callbackfn);", '[1].every(callbackfn); ["a"].every(callbackfn);',
    "function inner(callbackfn) { [1].some(callbackfn); }", "[].some(callbackfn);",
    "[1].some(callbackfn); inspect({ callbackfn });"])
    assert.ok(convert(fn + call).body.includes(fn.trim()), call);
});

test("promise sequence type follows private numeric pushes across callbacks", async () => {
  const sequence = extra => convert(`var steps = []; steps.push(1); ${extra}
    Promise.resolve().then(() => { steps.push(2); checkSequence(steps); }).then($DONE, $DONE);`,
    true, ["promiseHelper.js"]);
  const ok = sequence("");
  assert.match(ok.body, /let steps: number\[\]/);
  await check([ok], ([row]) => assert.equal(row.error, ""));
  for (const extra of ['steps.push("3");', 'other(steps);', 'other({ steps });', 'steps[2] = 0;', 'function checkSequence(a) {}'])
    assert.doesNotMatch(sequence(extra).body, /steps: number/);
});

test("typed array buffer factory passes the actual view buffer through", async () => {
  const c = convert(`testWithTypedArrayConstructors(function(T, make) {
    assert.sameValue(new T(make([7]))[0], 7);
    assert.sameValue(new T(make({ 0: 8, length: 1 }))[0], 8);
    assert.sameValue(new T(make(new Set([9])))[0], 9);
  }, [Uint8Array], ["arraybuffer"]);`, false, ["testTypedArray.js"]);
  assert.match(c.body, /Iterable<unknown> \| ArrayLike<unknown>/);
  assert.match(c.body, /\): ArrayBufferLike \{/);
  await check([c], ([r]) => assert.equal(r.error, ""));
});

test("Node references isolate builtins, asynchronous errors and completion", async () => {
  const asyncCase = body => convert(body, true);
  await check([
    convert("delete String.fromCharCode; Promise.resolve = null;"),
    asyncCase('Promise.resolve().then(() => { assert.sameValue(String.fromCharCode(65), "A"); $DONE(); });'),
    asyncCase('$DONE(Error("rejected"));'),
    asyncCase('$DONE(); setTimeout(() => $DONE(), 10);'),
    asyncCase('$DONE(); setTimeout(() => Promise.reject(Error("leaked")), 10);'),
    asyncCase("void 0;"),
    asyncCase("Promise.resolve().then(() => $DONE());"),
  ], ([mutation, next, rejection, twice, leak, timeout, clean], dir) => {
    assert.equal(mutation.error, "");
    assert.equal(next.error, "");
    assert.doesNotMatch(readFileSync(join(dir, "1/case.ts"), "utf8"), /await \$done/);
    assert.match(next.imports, /await \$done1/);
    assert.match(rejection.error, /rejected/);
    assert.match(twice.error, /duplicate/);
    assert.match(leak.error, /leaked/);
    assert.match(timeout.error, /timeout/);
    assert.equal(clean.error, "");
    assert.equal(clean.stdout, "PASS\n");
  });
});

test("second Node comparison separates async cases and writes to builtins", () => {
  assert.ok(needsOwnGraph(convert("$DONE();", true)));
  assert.ok(needsOwnGraph(convert("delete String.fromCharCode;")));
  assert.ok(needsOwnGraph(convert('Promise["resolve"] = null;')));
  assert.ok(!needsOwnGraph(convert('assert.sameValue(String.fromCharCode(65), "A");')));
});
