// The limit of nesting (TSS1090), asked of the native compiler. A module that is the whole program is checked on the calling thread;
// the modules of a program with several are checked on workers.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { nativeLith } from "../../../tools/lib/native-lith.mjs";

const k = "const k: number = Math.random() > 2 ? 1 : 3;\n";
// `below` is close to the limit of 1300 levels (128 for literals), or to where tsc's own limits end a shape.
const KINDS = [
  { name: "plus", below: 1200, source: n => `${k}console.log(${"k + ".repeat(n)}1);\n` },
  { name: "member", below: 1200, source: n => `${k}console.log(String(k)${".toString()".repeat(n)});\n` },
  { name: "call", below: 1200, source: n => `const f = (a: number): number => a;\nconsole.log(${"f(".repeat(n)}1${")".repeat(n)});\n` },
  { name: "not", below: 1200, source: n => `${k}console.log(${"!".repeat(n)}(k > 0));\n` },
  { name: "paren", below: 1200, source: n => `${k}console.log(${"(".repeat(n)}k${")".repeat(n)});\n` },
  { name: "block", below: 1200, source: n => `${"{".repeat(n)}console.log(1);${"}".repeat(n)}\n` },
  { name: "elseif", below: 1000, source: n => `${k}${"if (k === 1) {} else ".repeat(n)}{ console.log(k); }\n` },
  { name: "array", below: 100, source: n => `console.log(JSON.stringify(${"[".repeat(n)}${"]".repeat(n)}).length);\n` },
  { name: "object", below: 100, source: n => `const o = ${"{ a: ".repeat(n)}1${" }".repeat(n)};\nconsole.log(JSON.stringify(o).length);\n` },
];
const ABOVE = [3000, 20000];

function check(lith, dir) {
  return new Promise(done => {
    execFile(lith, ["check", "--no-cache", "--jobs", "2", "main.ts"], { cwd: dir, timeout: 600_000, maxBuffer: 32 << 20 },
      (error, stdout, stderr) => done({ status: error ? error.code ?? error.signal : 0, text: stdout + stderr }));
  });
}

/** tsc ends some shapes by itself (TS2563) before the limit is met. */
const refused = (text, file) => new RegExp(`\\b${file}:\\d+:\\d+: error (TSS1090|TS2563):`).test(text);

test("deep nesting compiles below the limit and is diagnosed above it", async t => {
  const lith = nativeLith();
  const root = mkdtempSync(join(tmpdir(), "lith-nesting-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = (name, files) => {
    const dir = join(root, name);
    mkdirSync(dir);
    for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text);
    return dir;
  };
  const checks = [];
  for (const n of [undefined, ...ABOVE]) {
    const sources = KINDS.map(kind => [kind.name, `export {};\n${kind.source(n ?? kind.below)}`]);
    for (const [name, text] of sources) {
      checks.push({ dir: project(`${name}-${n ?? "below"}`, { "main.ts": text }), files: n === undefined ? [] : ["main.ts"] });
    }
    checks.push({
      dir: project(`workers-${n ?? "below"}`, {
        ...Object.fromEntries(sources.map(([name, text]) => [`${name}.ts`, text])),
        "main.ts": sources.map(([name]) => `import "./${name}.js";\n`).join(""),
      }),
      files: n === undefined ? [] : sources.map(([name]) => `${name}.ts`),
    });
  }
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(8, availableParallelism()) }, async () => {
    while (next < checks.length) {
      const { dir, files } = checks[next++];
      const { status, text } = await check(lith, dir);
      // No file to refuse: the program is accepted. Otherwise the compiler ends with its status for diagnostics, not with a signal or a trap.
      assert.equal(status, files.length === 0 ? 0 : 1, `${dir}\n${text.slice(0, 4000)}`);
      for (const file of files) assert.ok(refused(text, file), `${file} of ${dir} is not refused\n${text.slice(0, 4000)}`);
    }
  }));
});
