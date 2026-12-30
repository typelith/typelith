import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runProblem } from "../corpus/compare.mjs";

test("a program is judged by the corpus rules, with or without an expected stdout", t => {
  const dir = mkdtempSync(join(tmpdir(), "run-problem-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const expectedFile = join(dir, "a.expected");
  const judge = (outcome, run, row = null) => runProblem({ outcome, row, expectedFile },
    { code: 0, signal: null, stderr: "", ...run, stdout: Buffer.from(run.stdout ?? "") });
  assert.equal(judge("ok", { stdout: "x" }), undefined);
  assert.match(judge("ok", { code: 3 }), /expected completion, got exit 3/);
  assert.equal(judge("ok", { code: 13 }, { exit: 13 }), undefined);
  assert.match(judge("ok", { code: 0 }, { exit: 13 }), /expected completion with exit 13, got exit 0/);
  assert.match(judge("ok", { code: 128, signal: "SIGSEGV" }), /SIGSEGV/);
  assert.match(judge("uncaught", { code: 0 }), /expected an uncaught exception, got exit 0/);
  assert.equal(judge("uncaught", { code: 1, stderr: "Uncaught Error: x\n" }), undefined);
  writeFileSync(expectedFile, "right\n");
  assert.equal(judge("ok", { stdout: "right\n" }), undefined);
  assert.match(judge("ok", { stdout: "wrong\n" }), /stdout differs/);
});

test("a guard program passes only with its recorded TypeError at its recorded place", t => {
  const dir = mkdtempSync(join(tmpdir(), "run-problem-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const expectedFile = join(dir, "a.expected");
  writeFileSync(expectedFile, "one\ntwo\nthree\n");
  const lied = "Uncaught TypeError: value does not match its declared type";
  const judge = (guard, stdout, stderr, code = 1) => runProblem({ outcome: "guard", row: { guard }, expectedFile }, { code, signal: null, stderr, stdout: Buffer.from(stdout) });
  const guard = { stdout: 4, uncaught: lied };
  assert.equal(judge(guard, "one\n", `${lied}\n`), undefined);
  assert.match(judge(guard, "one\n", `${lied} @typelith-workspace:a.ts#f:3\n`), /expected "Uncaught TypeError: value/);
  assert.match(judge(guard, "", `${lied}\n`), /stdout differs/);
  assert.match(judge(guard, "one\ntwo\n", `${lied}\n`), /stdout differs/);
  assert.match(judge(guard, "one\n", "Uncaught TypeError: x is not a function\n"), /expected "Uncaught TypeError: value/);
  assert.match(judge(guard, "one\ntwo\nthree\n", "", 0), /got null \(exit 0\)/);
  assert.match(judge(undefined, "one\n", `${lied}\n`), /needs `guard`/);
});
