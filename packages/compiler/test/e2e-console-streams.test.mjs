// What a program writes to stderr (the corpus compares stdout only): console.error and warn, and a locale the program was
// built without, which used to format as the default language in silence (gaps A-15).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { buildProgram } from "./support/build-program.mjs";

const root = resolve(import.meta.dirname, "../../..");
const fixture = (name) => join(root, "packages/compiler/test/fixtures", name);

function run(t, name, mode) {
  // outside the checkout, whose package.json lists locales
  const cwd = mkdtempSync(join(tmpdir(), "lith-streams-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  copyFileSync(fixture(name), join(cwd, "main.ts"));
  const exe = join(cwd, "program");
  buildProgram(["--" + mode, join(cwd, "main.ts"), "-o", exe], { cwd: root });
  const r = spawnSync(exe, { encoding: "utf8", timeout: 30000, env: { ...process.env, LC_ALL: "en_US.UTF-8" } });
  assert.equal(r.status, 0, r.stderr);
  return [r.stdout, r.stderr];
}

for (const mode of ["dev", "release"]) {
  test(`each console method writes to the stream Node uses (${mode})`, t => {
    const node = spawnSync(process.execPath, [fixture("console-streams.ts")], { encoding: "utf8", timeout: 30000 });
    assert.deepEqual(run(t, "console-streams.ts", mode), [node.stdout, node.stderr]);
    assert.match(node.stderr, /^error 4\nwarn 5\nAssertion failed\nAssertion failed: failed 6\n/);
  });

  test(`console.trace writes what Node does, with the frames of the program's functions (${mode})`, t => {
    // the code of the file itself has no name in Node, and below it are the frames of Node
    // V8 gives the column of the name of a method, lith that of its call
    const text = (s) => s.replace(/^ {4}at (?!(inner|outer) ).*\n/gm, "").replace(/\(\S*?\.ts:(\d+):\d+\)/g, "($1)");
    const node = spawnSync(process.execPath, [fixture("console-trace.ts")], { encoding: "utf8", timeout: 30000 });
    const [stdout, stderr] = run(t, "console-trace.ts", mode);
    assert.deepEqual([stdout, text(stderr)], ["", text(node.stderr)]);
    assert.equal(text(node.stderr), "Trace: at 1 { a: 2 }\nTrace\nTrace: in\n    at inner (3)\n    at outer (4)\nTrace: object\n    at outer (4)\n");
    assert.match(stderr, /^Trace: at 1 \{ a: 2 \}\n    at <init> \(\S+\.ts:1:1\)\n/);
  });

  test(`a locale the program has no data for is reported once per language (${mode})`, t => {
    const [stdout, stderr] = run(t, "intl-unbundled.ts", mode);
    assert.equal(stdout, "1,234.5 1,234.5 1,234.5 0\n1,234.5 1,234.5 1/1/1970 1,234.5\n");
    const warning = (locale) => `lith: Intl has no data for locale "${locale}" in this program and uses "en-US"; add it to "lith": { "locales": [...] } in package.json (now: en)\n`;
    assert.equal(stderr, "--\n" + warning("de-DE") + warning("fr"));
  });
}
