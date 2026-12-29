// Native regression for reads of a deferred `let`. These reads intentionally differ from JS.
import assert from "node:assert/strict";
import test from "node:test";
import { caseModules } from "./support/case-binary.mjs";

const cases = [
  ["global", `let g: Box;
    function read() { return g.value; }
    attempt(read); g = new Box(); attempt(read);`, "true\n42\n"],
  ["capture", `function run(init: boolean) { let loc: Box; const f = () => loc.value; if (init) loc = new Box(); return f(); }
    attempt(() => run(false));`, "true\n"],
  ["write", `let effects = 0;
    function rhs() { effects++; return new Box(); }
    function write() { g = rhs(); return g.value; }
    attempt(write); let g: Box; attempt(write); console.log(effects);`, "true\n42\n2\n"],
  ["allowed", `let g: Box | undefined;
    function run() { let loc: Box; loc = new Box(); const f = () => loc.value; return f(); }
    console.log(g); attempt(run);`, "undefined\n42\n"],
];
const programs = Object.fromEntries(cases.map(([name, body]) => [name, `class Box { value = 42; }
      function attempt(f: () => number): void {
        try { console.log(f()); } catch (e) { console.log(e instanceof ReferenceError); }
      }
      ${body}`]));
const built = Object.fromEntries(["--dev", "--release"].map(mode => [mode, caseModules(programs, { args: [mode, "--jobs", "4"] })]));
for (const [name, , expected] of cases) {
  for (const mode of ["--dev", "--release"]) test(name + " " + mode, () => assert.equal(built[mode].output(name), expected));
}
