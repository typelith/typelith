// The file system programs of tests/ext/node-tests/cases: ours, after the subjects of nodejs/node test/parallel/test-fs-*.
// Each runs on Node and on Lith; every check prints one line.
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const CASES = resolve(import.meta.dirname, "../../../tests/ext/node-tests/cases");
/** test/parallel/test-fs-*.{js,mjs} at the pinned revision. */
const UPSTREAM_FS_FILES = 407;

const SPOIL = 'const spoil: string = "";';
const prelude = `import * as fs from "lith:fs";
import * as path from "lith:path";
import { tmpdir, spawnSync } from "lith:process";
const dir: string = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "lith-ext-fs-")));
let ran = 0;
${SPOIL}
function p(name: string): string { return path.join(dir, name); }
function show(v: unknown): string {
  if (v === undefined) return "undefined";
  if (typeof v === "number") return Object.is(v, -0) ? "-0" : String(v);
  if (typeof v === "string") return JSON.stringify(v);
  if (v instanceof Uint8Array) return "bytes[" + Array.from(v).join(",") + "]";
  if (Array.isArray(v)) return "[" + (v as unknown[]).map(show).join(",") + "]";
  return String(v);
}
function fail(e: unknown): string {
  const x = e as { name: string; code?: string; message: string };
  return "!" + x.name + " " + String(x.code) + " " + x.message.split(dir).join("<d>");
}
function line(label: string, text: string): void {
  console.log(label, "=>", ran === 1 ? text + spoil : text);
}
function check(label: string, f: () => unknown): void {
  ran++;
  try { line(label, show(f())); } catch (e) { line(label, fail(e)); }
}
async function checkAsync(label: string, f: () => Promise<unknown>): Promise<void> {
  ran++;
  try { line(label, show(await f())); } catch (e) { line(label, fail(e)); }
}
`;
const tail = `fs.rmSync(dir, { recursive: true, force: true });
console.log("checks " + ran);
`;

const count = text => text.match(/^(?:await )?check(?:Async)?\(/gm)?.length ?? 0;
const upstream = text => text.match(/test-fs-[a-z0-9-]+\.m?js/g) ?? [];
const program = (id, body) => ({ id, checks: count(body), files: { "main.ts": prelude + body + tail } });

let tally;
export function convert() {
  const seen = new Set();
  const out = readdirSync(CASES).filter(f => f.endsWith(".ts")).sort().map(f => {
    const body = readFileSync(join(CASES, f), "utf8");
    for (const name of upstream(body)) seen.add(name);
    return program(f.slice(0, -3), body);
  });
  tally = { source: UPSTREAM_FS_FILES, converted: seen.size, skipped: { "not rewritten (hand-picked)": UPSTREAM_FS_FILES - seen.size } };
  return out;
}
export const accounting = () => tally;
export function sabotage(c) {
  const text = c.files["main.ts"].replace(SPOIL, 'const spoil: string = " spoiled";');
  if (text === c.files["main.ts"]) throw Error(c.id + ": nothing to spoil");
  return { files: { "main.ts": text } };
}

export function selfTest() {
  const c = program("t", 'check("a", () => 1);\nawait checkAsync("b", async () => 2);\n// check("c")\n');
  if (c.checks !== 2) throw Error("node-tests: checks are miscounted");
  if (!sabotage(c).files["main.ts"].includes('" spoiled"')) throw Error("node-tests: sabotage");
}
