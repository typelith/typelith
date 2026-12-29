// pure-init.ts drops an unread `new C()` of a std class without looking inside the constructor. This lists every class a program can
// construct that way and runs them all: none may throw, print, or keep the process alive. A class that cannot meet this must not be
// droppable; mark it with a flag on the class, not by name.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { buildProgram } from "./support/build-program.mjs";
import { compileSource } from "./support/front-end.mjs";

const root = resolve(import.meta.dirname, "../../..");
const EXPECTED = [
  "AbortController ArrayBuffer AsyncContext.Snapshot AsyncContext.Variable AsyncDisposableStack AsyncLocalStorage Blob",
  "DOMException DisposableStack Error EvalError EventTarget Float32Array Float64Array FormData Headers Int16Array Int32Array",
  "Int8Array Intl.Collator Intl.DateTimeFormat Intl.ListFormat Intl.NumberFormat Intl.PluralRules Intl.RelativeTimeFormat",
  "Intl.Segmenter Map RangeError ReadableStream ReferenceError Response Set SharedArrayBuffer SyntaxError Temporal.Duration",
  "Temporal.PlainTime TextDecoder TextDecoderStream TextEncoder TextEncoderStream TransformStream TypeError URIError",
  "URLSearchParams Uint16Array Uint32Array Uint8Array Uint8ClampedArray WeakMap WeakSet WritableStream",
].join(" ");

/** Every public name std binds (`X as __lib_Y`, `export class / const __lib_Y`): a superset of the constructors. */
function publicNames() {
  const dir = join(root, "packages/std/src"), names = new Set();
  for (const file of readdirSync(dir, { recursive: true })) {
    if (!String(file).endsWith(".ts")) continue;
    for (const m of readFileSync(join(dir, String(file)), "utf8").matchAll(/\b__lib_(?:new_)?([A-Z]\w*(?:\$[A-Z]\w*)*)\b/g)) names.add(m[1].replaceAll("$", "."));
  }
  return [...names].sort();
}

const program = (names) => `const made: unknown[] = [];
function make(name: string, build: () => unknown): void {
  try { made.push(build()); } catch (e) { console.log(name + " throws " + String(e)); }
}
${names.map((n) => `make("${n}", () => new ${n}());`).join("\n")}
console.log(made.length);
`;

/** The names whose unread `new X()` in a sideEffects:false package is dropped. */
async function droppable() {
  const pure = { "lib/package.json": JSON.stringify({ name: "lib", type: "module", sideEffects: false }) };
  const global = (name) => "made_" + name.replaceAll(".", "$");
  let names = publicNames();
  for (;;) {
    const lib = names.map((n) => `export const ${global(n)} = new ${n}();`).join("\n") + "\nexport function one(): number { return 1; }\n";
    try {
      const out = await compileSource('import { one } from "./lib/all.js"; console.log(one());', { stdClosure: true }, {}, undefined, undefined, undefined, { ...pure, "lib/all.ts": lib }); // a raw file: an entry file's exports are roots
      return names.filter((n) => !out.program.reachableDefs.has(`lib:all.ts#${global(n)}`));
    } catch (e) {
      const text = String(e.message), start = text.indexOf("[");
      if (start < 0) throw e;
      const rejected = new Set(JSON.parse(text.slice(start)).map((d) => d.line - 1)); // not a constructor, or needs an argument
      const kept = names.filter((_, i) => !rejected.has(i));
      if (kept.length === names.length) throw e;
      names = kept;
    }
  }
}

test("an argument-free `new` of a std class has no effect a program can see", async (t) => {
  const names = await droppable();
  assert.ok(names.includes("Map") && names.includes("TextDecoder"), "the list is measured, not empty");
  assert.equal(names.join(" "), EXPECTED, "a new class is droppable: check its constructor, then add it here");
  const dir = mkdtempSync(join(tmpdir(), "std-new-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, "main.ts"), exe = join(dir, "app");
  writeFileSync(input, program(names));
  buildProgram(["--dev", "--jobs", "4", input, "-o", exe]);
  const run = spawnSync(exe, [], { encoding: "utf8", timeout: 30000 });
  assert.deepEqual([run.status, run.signal, run.stdout, run.stderr], [0, null, `${names.length}\n`, ""]);
});
