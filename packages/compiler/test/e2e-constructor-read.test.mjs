// `x.constructor` of classes that no code names as values: every static member of the class value the root makes links, in a
// build that takes unchanged units from the cache too; a key the compiler cannot see never reads a wrong undefined; and a
// running image that has no class values restarts for the first read.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { nativeLith } from "../../../tools/lib/native-lith.mjs";
import { buildProgramAsync } from "./support/build-program.mjs";
import { stopping } from "./support/process-group.mjs";
import { COLD_START_MS } from "./support/watch-process.mjs";

const dir = mkdtempSync(join(tmpdir(), "lith-constructor-"));
after(() => rmSync(dir, { recursive: true, force: true }));
/** The same program under Node, which imports the `.ts` files themselves. */
function node(file) {
  const copy = file.replace(".ts", ".node.ts");
  writeFileSync(copy, readFileSync(file, "utf8").replace("/index.js", "/index.ts"));
  return execFileSync(process.execPath, ["--no-warnings", copy], { encoding: "utf8" });
}
let built = 0;
async function build(file, ...args) {
  const exe = join(dir, `app${built++}.out`);
  await buildProgramAsync([file, "-o", exe, ...args], { cwd: dir });
  return execFileSync(exe, { encoding: "utf8", timeout: 60000 });
}

mkdirSync(join(dir, "shapes"));
writeFileSync(join(dir, "package.json"), '{"name":"constructor-read","type":"module"}');
writeFileSync(join(dir, "shapes/package.json"), '{"name":"shapes","type":"module"}');
writeFileSync(join(dir, "shapes/index.ts"), `export default class Shape {
  static made = 2;
  static count(): number { return Shape.made; }
  static get label(): string { return "shape " + Shape.made; }
}
`);
// `fetch` keeps a class of the runtime (StaticAsset) whose static method has no body in any module.
const main = (read) => `import Shape from "./shapes/index.js";
class Square extends Shape { static side(): number { return 4; } }
const shapes: Shape[] = [new Shape(), new Square()];
export const load = (uri: string): Promise<Response> => fetch(uri);
if (shapes.length > 9) load("asset:x");
for (const s of shapes) console.log(${read});
`;
const READ = `s.constructor.name, (s.constructor as typeof Shape).count(), (s.constructor as typeof Shape).label, (s.constructor as typeof Square).side === undefined`;

// Each case builds files of its own
describe("x.constructor", { concurrency: availableParallelism() }, () => {

test("the static members of a class found through `constructor` link, also when its units come from the cache", async () => {
  const file = join(dir, "main.ts"), fresh = join(dir, "fresh.ts");
  const cache = join(dir, "cache");
  writeFileSync(fresh, main(READ));
  const expected = node(fresh);
  assert.equal(expected, "Shape 2 shape 2 true\nSquare 2 shape 2 false\n");
  // The builds from nothing share nothing with those through the cache, so they run beside them
  const fromNothing = Promise.all(["--dev", "--release"].map(async mode => assert.equal(await build(fresh, mode, "--no-cache"), expected, `${mode} from nothing`)));
  const throughCache = (async () => {
    for (const mode of ["--dev", "--release"]) {
      writeFileSync(file, main("s instanceof Square"));
      assert.equal(await build(file, mode, "--cache-dir", cache), "false\ntrue\n");
      writeFileSync(file, main(READ));
      assert.equal(await build(file, mode, "--cache-dir", cache), expected, `${mode} after a build without the read`);
    }
  })();
  await Promise.all([fromNothing, throughCache]);
});

const KEYS = `class Box { v = 1; }
function other() {}
const box = new Box();
console.log(box.constructor.name);
box.constructor = other;
console.log(box.constructor === other);
const shadow: { constructor: unknown } = box;
shadow.constructor = undefined;
console.log(shadow.constructor === undefined);
class Sub extends Box {}
class Base { v: number; constructor(v: number) { this.v = v; } }
class Derived extends Base {}
class Initialized extends Base { extra = 1; }
const derived = new Derived(7), initialized = new Initialized(8);
console.log(new Base(1).constructor.length, derived.constructor.length, initialized.constructor.length, Initialized.length, derived.v, initialized.v);
const xs: object[] = [new Sub(), new Uint8Array(1), new TypeError("t"), new Map<string, number>()];
const show = (v: unknown): string => typeof v === "function" ? v.name : String(v);
const k = "constructor", size = "length", bytes = new Uint8Array(3);
console.log(show(new Sub()[k]), show(bytes[k]), bytes[size]);
for (const { constructor: C } of xs) console.log(show(C));
for (const x of xs) console.log(show(Reflect.get(x, "constructor") as unknown), Reflect.has(x, "constructor"), Object.hasOwn(x, "constructor"));
const key = "constructor,v".split(",")[0]!;
console.log(Reflect.has(xs[0]!, key), show(Reflect.get({ constructor: 3 }, key) as unknown));
`;
// A key that is only known at run time: the runtime refuses an inherited member that is not `@reflect`; Node reads the class.
const COMPUTED = `for (const x of xs) {
  try { console.log("read " + show(Reflect.get(x, key) as unknown)); } catch (e) { console.log(e instanceof TypeError && e.message.includes("x.constructor") ? "TypeError" : "other"); }
}
`;

test("a key that names `constructor` reads the class or throws, never undefined", async () => {
  const file = join(dir, "keys.ts");
  writeFileSync(file, KEYS);
  const expected = node(file) + "TypeError\n".repeat(4);
  writeFileSync(file, KEYS + COMPUTED);
  await Promise.all(["--dev", "--release"].map(async mode => assert.equal(await build(file, mode), expected, mode)));
});

// Keys from outside the program: a dictionary answers for `constructor` as for any other word, before and after it is written.
const WORDS = `interface Counts { [word: string]: number }
const words = "a,constructor,a,constructor,constructor".split(",");
const fill = (o: Record<string, number>): string => {
  const first = String(o[words[1]!]);
  for (const w of words) o[w] = (o[w] ?? 0) + 1;
  return first + " " + JSON.stringify(o);
};
const signature: Counts = {}, record: Record<string, number> = {};
const parsed = JSON.parse('{"a":0}') as Record<string, number>, own = JSON.parse('{"constructor":4}') as Record<string, number>;
const bare = Object.create(null) as Record<string, number>;
for (const o of [signature, record, parsed, own, bare]) console.log(fill(o));
const lookup = (o: Record<string, unknown>): string => { try { return typeof o[words[1]!]; } catch { return "threw"; } };
console.log(lookup({ a: 1 }), lookup(JSON.parse("{}") as Record<string, unknown>), lookup([1] as unknown as Record<string, unknown>));
`;

test("a dictionary answers for a key from outside the program", async () => {
  const file = join(dir, "words.ts");
  writeFileSync(file, WORDS);
  const counts = 'undefined {"a":2,"constructor":3}\n';
  // An array is no dictionary: the word names one of its methods, and Node gives the function.
  const expected = counts + counts + counts + '4 {"constructor":7,"a":2}\n' + counts + "undefined undefined threw\n";
  await Promise.all(["--dev", "--release"].map(async mode => assert.equal(await build(file, mode), expected, mode)));
});

}); // describe

// Not beside the builds: its waits are for one watch on a machine that does nothing else of this file

test("a running program restarts for its first read of `constructor`, and for a class added after it", { timeout: COLD_START_MS + 210000 }, async () => {
  const file = join(dir, "hot.ts");
  const program = (body, extra = "") => `class Cat { v = 1; }
${extra}function probe(): string { return ${body}; }
let last = "";
setInterval(() => { const s = probe(); if (s !== last) { last = s; console.error("probe=" + s); } }, 10);
`;
  writeFileSync(file, program('"v" + new Cat().v'));
  const child = spawn(nativeLith(), ["watch", "--run", file, "--jobs", "2", "--cache-dir", join(dir, "hot-cache")],
    { cwd: dir, stdio: ["ignore", "pipe", "pipe"], detached: true });
  let log = "";
  child.stderr.on("data", b => { log += b; });
  child.stdout.on("data", b => { log += b; });
  // Text after `from` only: every step must show its own output.
  const until = async (re, from, ms = 90000) => {
    for (const end = performance.now() + ms; performance.now() < end; await new Promise(r => setTimeout(r, 20))) {
      if (re.test(log.slice(from))) return;
      if (child.exitCode !== null) break;
    }
    throw new Error(`no ${re} in:\n${log.slice(from)}`);
  };
  {
    await using _watch = stopping(child);
    await until(/probe=v1/, 0, COLD_START_MS);
    await until(/\[hot-ready\]/, 0);
    for (const [source, value] of [
      [program('new Cat().constructor.name'), "Cat"],
      [program('new Dog().constructor.name', "class Dog {}\n"), "Dog"],
    ]) {
      const from = log.length;
      writeFileSync(file, source);
      await until(new RegExp(`probe=${value}\\b`), from);
      assert.match(log.slice(from), /\[hot-restart\] constructor_read/);
      assert.doesNotMatch(log.slice(from), /probe=undefined|TypeError/);
      await until(/\[hot-ready\]/, from);
    }
  }
});
