// Unified E2E & compile-time diagnostic suite for typed `lith:serde`:
// - Runtime scenarios execute together in ONE `dev` build and ONE `release` build,
//   isolated by section markers `=== <ID> ===` so each scenario keeps its exact Node-26 / RFC-8949 reference assertion.
// - All 9 compile-time rejection scenarios run in-memory via `compileSource` sharing `SHARED_CACHE` (zero CLI cold spawns).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { emitDevUnits } from "../src/driver/pipeline.ts";
import { sym } from "../src/emit/ir/m5-mangle.ts";
import { releaseLowering } from "../src/mir/pipeline/release-pipeline.ts";
import { checkoutAbi } from "./support/rt-table.mjs";
import { buildProgram, runProgram } from "./support/build-program.mjs";
import { compileSource } from "./support/front-end.mjs";
import { generateModulesDts } from "../../../tools/codegen/gen-dts.mjs";

const run = exe => runProgram(exe, [], { timeout: 240000 }).trimEnd();

function executeSections(t, source, release) {
  const dir = mkdtempSync(join(tmpdir(), "serde-batch-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "main.ts");
  const exe = join(dir, "main");
  writeFileSync(file, source);
  buildProgram([file, "-o", exe, ...(release ? ["--release"] : [])]);
  const stdout = run(exe);
  const sections = new Map();
  let current = undefined;
  for (const line of stdout.split("\n")) {
    const m = /^=== (.+) ===$/.exec(line);
    if (m) {
      current = [];
      sections.set(m[1], current);
    } else if (current !== undefined) {
      current.push(line);
    }
  }
  return sections;
}

// RFC 8949 reference encoder for non-negative ints, text strings, definite maps.
function cborRef(v) {
  const head = (major, n) => n < 24 ? [major << 5 | n] : n < 256 ? [major << 5 | 24, n] : [major << 5 | 25, n >> 8, n & 255];
  const hex = (bytes) => bytes.map((b) => (b < 16 ? "0" : "") + b.toString(16)).join("");
  const enc = (x) => {
    if (typeof x === "number") return head(0, x);
    if (typeof x === "string") { const u = [...Buffer.from(x, "utf8")]; return [...head(3, u.length), ...u]; }
    const entries = Object.entries(x).filter(([, y]) => y !== undefined);
    return [...head(5, entries.length), ...entries.flatMap(([k, y]) => [...enc(k), ...enc(y)])];
  };
  return hex(enc(v));
}

// Precompute UTF-8 collision + 2nd required bitmask fixture (33 fields)
const wideRowFull = Object.fromEntries(["a", "A", "π", "é", ...Array.from({ length: 29 }, (_, i) => "n" + i)].map((k, i) => [k, i]));
const wideShape = Object.keys(wideRowFull).map((k) => JSON.stringify(k) + ":number").join(";");
const wideInput = JSON.stringify(wideRowFull).replace('"π"', '"\\u03c0"');
const wideExpectedObj = JSON.parse(wideInput);
const wideRowMissing = { ...wideRowFull };
delete wideRowMissing.n28;

const batchedProgram = String.raw`
import {
  json, json5, toml, yaml, dotenv, cbor,
  decode, encode, safeDecode, codec, SerdeError,
  type Format, type SerdeReader, type SerdeWriter, type FieldTable,
} from "lith:serde";

const hex = (b: Uint8Array): string => Array.from(b).map(x => (x < 16 ? "0" : "") + x.toString(16)).join("");
const bytes = (h: string): Uint8Array => {
  const o = new Uint8Array(h.length / 2);
  for (let i = 0; i < o.length; i++) o[i] = parseInt(h.slice(2 * i, 2 * i + 2), 16);
  return o;
};
function t(name: string, f: () => string): void {
  try { console.log(name, f()); } catch (e) { console.log(name, "THROW", String(e)); }
}
function sec(id: string): void { console.log("=== " + id + " ==="); }

// 1. Six native formats, options, nested errors & standard values
function runMatrix(): void {
  sec("matrix");
  {
    interface R { x: number; y: string }
    const row: R = { x: 3, y: "ok" };
    console.log(encode<R>(json, row));
    console.log(decode<R>(json5, "{x:3,y:'ok',}").x, encode<R>(json5, row));
    console.log(decode<R>(yaml, "x: 4\ny: ok").x);
    console.log(decode<R>(dotenv, "x=5\ny=ok").x);
    console.log(decode<R>(toml, encode<R>(toml, row)).x);
    console.log(decode<R>(cbor, encode<R>(cbor, row)).x);
    console.log(safeDecode<R>(json, "{}").ok);
    const c = codec<R>(json);
    console.log(c.encode(c.decode('{"x":1,"y":"2"}')));
  }
  {
    interface R { fullName: string; age: number; secret?: string }
    const row = decode<R>(json, '{"full_name":"Ben","secret":"x","more":1}', { renameAll: "snake_case", defaults: { age: 42 }, skip: ["secret"], unknownFields: "ignore" });
    console.log(row.fullName, row.age, row.secret, Object.keys(row));
    console.log(encode<R>(json, row, { rename: { fullName: "name" }, skip: ["secret"] }));
    console.log(safeDecode<R>(json, '{"fullName":"A","age":33,"bad":0}', { unknownFields: "deny" }).ok);
  }
  {
    interface R { x: number }
    const v = decode<R>(json, '{"x":"23"}', { with: { x: { fromWire: (s: string): number => Number(s) } } });
    console.log(v.x + 1);
    console.log(encode<R>(json, v, { with: { x: { fromWire: (s: string): number => Number(s), toWire: (n: number): string => String(n) } } }));
  }
  {
    interface P { servers: { http_port: number }[] }
    const r = safeDecode<P>(json, '{"servers":[{"http_port":3},{"http_port":"bad"}]}');
    if (!r.ok) console.log(r.error.path);
    console.log(JSON.parse<{ a: number }>('{"a":"bad","a":1}').a);
  }
  {
    console.log(JSON.stringify(decode<number[] | string[]>(json, '["hi"]')));
    console.log(safeDecode<number[] | string[]>(json, '[1,"x"]').ok);
  }
  {
    interface V { bytes: Uint8Array; big: bigint; site: URL; flags: Set<number>; table: Map<string, number> }
    const input = '{"bytes":"AQID","big":"123456789012345678901","site":"https://example.org/","flags":[1,2,1],"table":{"a":3}}';
    const v = decode<V>(json, input);
    console.log(v.bytes[1], v.big, v.site.href, v.flags.size, v.table.get("a"));
    console.log(encode<V>(json, v));
    console.log(decode<V>(cbor, encode<V>(cbor, v)).big);
  }
  {
    interface Data { x: number }
    const d = decode<Data>(json, '{"foo":[true, {"z":"y"}],"x":1}');
    console.log(encode<Data>(json, d));
    console.log(JSON.stringify({ name: "Bob", age: 5 }));
  }
}

// 2. Third-party custom Format + codec(format expr) evaluated once
class ShiftReader implements SerdeReader {
  value: number;
  constructor(s: string) { this.value = Number(s) + 1; }
  readFloat(_bits: 32 | 64): number { return this.value; }
  tag(): number { return 3; }
  saveMark(): number { return 0; }
  restoreMark(_m: number): void {}
  skip(): void {}
  readNull(): null { throw new Error(); }
  readBool(): boolean { throw new Error(); }
  readInteger(bits: 8 | 16 | 32, signed: boolean): number;
  readInteger(bits?: 64, signed?: boolean): bigint;
  readInteger(_bits?: number): number | bigint { throw new Error(); }
  readString(): string { throw new Error(); }
  readBytes(): Uint8Array { throw new Error(); }
  openArray(): number { throw new Error(); }
  openMap(): number { throw new Error(); }
  arrayNext(_s: number): boolean { throw new Error(); }
  mapNextField(_s: number, _t: FieldTable): number { throw new Error(); }
  key(): string { throw new Error(); }
  finish(): void {}
}
const events: string[] = [];
class ShiftWriter implements SerdeWriter<string> {
  output = "";
  writeFloat(n: number, _bits: 32 | 64): void { this.output = String(n - 1); }
  writeString(_s: string): void { throw new Error(); }
  writeInteger(n: number, bits: 8 | 16 | 32, signed: boolean): void;
  writeInteger(n: bigint, bits?: 64, signed?: boolean): void;
  writeInteger(_n: number | bigint): void { throw new Error(); }
  writeNull(): void { throw new Error(); }
  writeBool(_v: boolean): void { throw new Error(); }
  writeBytes(_b: Uint8Array): void { throw new Error(); }
  beginMap(_n: number): void { throw new Error(); }
  beginArray(_n: number): void { throw new Error(); }
  endMap(): void { throw new Error(); }
  endArray(): void { throw new Error(); }
  writeKey(_k: string): void { throw new Error(); }
  finish(): string { events.push("finish"); return this.output; }
}
class Shift implements Format<string> {
  reader(s: string): ShiftReader { return new ShiftReader(s); }
  writer(): ShiftWriter { events.push("writer"); return new ShiftWriter(); }
}
function runCustomFormat(): void {
  sec("custom");
  const shift = new Shift();
  console.log(decode<number, string>(shift, "14"), encode<number, string, string>(shift, 15));
  let calls = 0;
  function make(): Shift { calls++; return new Shift(); }
  const c = codec<number, string, string>(make());
  console.log(c.decode("14"), c.encode(15), c.decode("20"), "calls", calls);
  sec("evaluation");
  events.length = 0;
  function format(): Shift { events.push("format"); return new Shift(); }
  function value(): number { events.push("value"); return 9; }
  function boom(): never { events.push("boom"); throw new Error("input"); }
  try { safeDecode<number>(json, boom()); } catch { events.push("outer"); }
  try { safeDecode<number, string>(format(), boom()); } catch { events.push("outer"); }
  encode<number, string, string>(format(), value());
  try { encode<number, string, string>(format(), boom()); } catch { events.push("outer"); }
  console.log(events.join(","));
}

// 3. UTF-8 collisions, escaped keys & second required bitmask
function runUtf8Wide(): void {
  sec("utf8-wide");
  interface Wide { ${wideShape} }
  const result = JSON.parse<Wide>(${JSON.stringify(wideInput)});
  console.log(result.a, result.A, result.π, result.é, result.n28);
  const missing = safeDecode<Wide>(json, ${JSON.stringify(JSON.stringify(wideRowMissing))});
  console.log(missing.ok);
  if (!missing.ok) console.log(missing.error.path, missing.error.expected, missing.error.offset);
}

function runFieldErrors(): void {
  sec("field-errors");
  function show(e: SerdeError): void {
    console.log(e.name, e.path, e.expected, e.offset, e.message);
  }
  const c = codec<{ items: number[] }>(json, { rename: { items: "wire" }, unknownFields: "deny" });
  for (const text of ['{"wire":[1,"bad"]}', '{"other":0}', '{}']) {
    const result = c.safeDecode(text);
    if (!result.ok) show(result.error);
  }
  const nested = safeDecode<{ items: { n: number }[] }>(json, '{"wire":[{"n":false}]}', { rename: { items: "wire" } });
  if (!nested.ok) show(nested.error);
  const mixed = safeDecode<{ a: number; b?: number; c: string; d: boolean }>(json, '{"a":1}', { rename: { c: "C" } });
  if (!mixed.ok) show(mixed.error);
  const converted = safeDecode<{ id: number }>(json, '{"id":"bad"}', {
    with: { id: { fromWire: (_: string): number => { throw "invalid"; } } },
  });
  if (!converted.ok) show(converted.error);
  const skipped = safeDecode<{ x?: number }>(cbor, bytes("a16178ff"), { skip: ["x"] });
  if (!skipped.ok) show(skipped.error);
  console.log(JSON.parse<{ a: number }>('{"a":{"a":0},"\\u0061":1}').a);
  const escaped = codec<number>(json);
  console.log(Object.keys(escaped).join(","), escaped.encode(1));
}

// 4. Surrogate keys, Record/unknown/union encode & SerdeError shapes
function runSurrogates(): void {
  sec("surrogates");
  interface Surr { "\ud800": number; "\udc00": number; "😀": number; }
  const s = decode<Surr>(json, '{"\\ud800":1,"\\udc00":2,"' + "\ud83d" + "\ude00" + '":3}');
  console.log(s["\ud800"], s["\udc00"], s["😀"]);
  console.log(encode<Record<string, number>>(json, { b: 2, "0": 1 }, { unknownFields: "ignore" }));
  console.log(encode<unknown>(json, { a: [1, true, null, "x"] }));
  console.log(encode<"fast" | "safe">(json, "fast"), encode<number | string | null>(json, 7), encode<number[] | string[]>(json, ["a"]));
  const r1 = safeDecode<{ nums: number[] }>(json, '{"nums":[1,"bad"]}');
  if (!r1.ok) console.log(r1.error instanceof SerdeError, r1.error.path, r1.error.expected);
  const r2 = safeDecode<number>(json, '"bad"');
  if (!r2.ok) console.log(r2.error instanceof SerdeError, r2.error.path, r2.error.expected);
}

// 5. Union writer without matching arm throws instead of truncating
function runIf76UnionWriter(): void {
  sec("if76-union-writer");
  type Arrays = number[] | string[];
  type Disc = { kind: "a"; x: number } | { kind: "b"; y: string };
  function attempt(label: string, fn: () => string): void {
    try { console.log(label, fn()); } catch (e) { console.log(label, "threw", e instanceof SerdeError || e instanceof TypeError); }
  }
  attempt("arr-ok", () => encode<Arrays>(json, [1, 2]));
  attempt("arr-str", () => encode<Arrays>(json, ["a", "b"]));
  attempt("arr-empty", () => encode<Arrays>(json, []));
  attempt("arr-bad", () => encode<Arrays>(json, [true] as unknown as Arrays));
  attempt("disc-a", () => encode<Disc>(json, { kind: "a", x: 1 }));
  attempt("disc-b", () => encode<Disc>(json, { kind: "b", y: "z" }));
  attempt("disc-bad", () => encode<Disc>(json, { kind: "c" } as unknown as Disc));
  attempt("tag-bad", () => encode<number | string>(json, true as unknown as number | string));
  attempt("cbor-bad", () => String(encode<Arrays>(cbor, [null] as unknown as Arrays).length));
}

// 6. Named members plus string index (Shape slots + ext, JSON & CBOR)
function runDictWithDeclaredMembers(): void {
  sec("dict-extra");
  interface Tagged { tag: string; [k: string]: string }
  interface Counted { n: number; label?: string; [k: string]: number | string | undefined }
  interface Sub extends Tagged { x: string }
  const a: Tagged = { tag: "t", x: "1", y: "2" };
  console.log(encode<Tagged>(json, a));
  const b = decode<Tagged>(json, '{"tag":"t","x":"1","y":"2"}');
  console.log(encode<Tagged>(json, b), b.tag, b["x"], b["y"]);
  console.log(encode<Tagged>(json, { tag: "only" }));
  const c: Counted = { n: 1, label: "L", w: 2, z: "s" };
  console.log(encode<Counted>(json, c));
  console.log(encode<Counted>(json, decode<Counted>(json, '{"w":2,"n":1,"z":"s"}')));
  const sub: Sub = { tag: "t", x: "1" };
  const wide = { tag: "t", x: "1", y: "2" };
  const wm = { n: 1, label: "L", w: 2, v: undefined };
  console.log(encode<Tagged>(json, wide));
  console.log(hex(encode<Tagged>(cbor, wide)));
  console.log(encode<Tagged>(json, sub));
  console.log(hex(encode<Tagged>(cbor, sub)));
  console.log(encode<Tagged>(json, { tag: "t", x: "1" }));
  console.log(hex(encode<Tagged>(cbor, { tag: "only" })));
  console.log(encode<Counted>(json, wm));
  console.log(hex(encode<Counted>(cbor, wm)));
  console.log(hex(encode<Counted>(cbor, { n: 1, w: 2, gone: undefined })));
  console.log(JSON.stringify(decode<Record<string, string>>(cbor, encode<Tagged>(cbor, wide))));
}

// 7. Map<string, V> & Map<literal, V> read/write validation
function runMapKeys(): void {
  sec("map-keys");
  const m = new Map<string, number>([["b", 2], ["a", 1]]);
  console.log(encode<Map<string, number>>(json, m));
  console.log(decode<Map<string, number>>(json, '{"x":3}').get("x"));
  const k = new Map<"p" | "q", number>([["q", 5]]);
  console.log(encode<Map<"p" | "q", number>>(json, k));
  t("map-ok", () => String(decode<Map<"a" | "b", number>>(json, '{"a":1}').size));
  t("map-badkey", () => String(safeDecode<Map<"a" | "b", number>>(json, '{"c":1}').ok));
  t("map-plain", () => String(decode<Map<string, number>>(json, '{"c":1}').get("c")));
  t("map-write-ok", () => encode<Map<"a" | "b", number>>(json, new Map<"a" | "b", number>([["b", 2]])));
  t("map-write-bad", () => encode<Map<"a" | "b", number>>(json, new Map<string, number>([["zz", 1]]) as unknown as Map<"a" | "b", number>));
}

// 8. CBOR integers into number | string unions (RFC 8949 Appendix A)
function runCborIntUnion(): void {
  sec("cbor-int-union");
  type NS = number | string;
  for (const h of ["00", "1818", "182a", "1903e8", "1a000f4240", "20", "3903e7", "f93e00", "fb3ff199999999999a", "6161"]) {
    const v = decode<NS>(cbor, bytes(h));
    console.log(h, typeof v, String(v), hex(encode<NS>(cbor, v)));
  }
  console.log(decode<NS>(cbor, encode<NS>(cbor, 42)));
  console.log(decode<number | string | null>(cbor, bytes("182a")), decode<number | string | null>(cbor, bytes("f6")));
}

// 9. Mixed scalar literal unions, integer discriminants & smuggled values
function runS10Literals(): void {
  sec("s10-literals");
  type L1 = 1 | 2 | 3;
  type L2 = "a" | "b" | 1 | true;
  t("l1-cbor", () => String(decode<L1>(cbor, bytes("02"))));
  t("l1-cbor-float", () => String(decode<L1>(cbor, bytes("f94000"))));
  t("l1-json", () => String(decode<L1>(json, "2")));
  t("l1-bad", () => String(safeDecode<L1>(cbor, bytes("05")).ok));
  t("l2-a", () => String(decode<L2>(cbor, bytes("6161"))));
  t("l2-1", () => String(decode<L2>(cbor, bytes("01"))));
  t("l2-t", () => String(decode<L2>(cbor, bytes("f5"))));
  t("l2-bad", () => String(safeDecode<L2>(cbor, bytes("02")).ok));
  t("l2-badstr", () => String(safeDecode<L2>(cbor, bytes("6163")).ok));

  type Op = { op: 1; a: string } | { op: 2; b: number };
  const show = (o: Op): string => o.op === 1 ? "a=" + o.a : "b=" + o.b;
  t("op-json2", () => show(decode<Op>(json, '{"op":2,"b":5}')));
  t("op-json1", () => show(decode<Op>(json, '{"op":1,"a":"s"}')));
  t("op-cbor2", () => show(decode<Op>(cbor, bytes("a2626f70026162" + "05"))));
  t("op-cbor1", () => show(decode<Op>(cbor, bytes("a2626f70016161" + "6173"))));
  t("op-cbor-bad", () => String(safeDecode<Op>(cbor, bytes("a2626f70036162" + "05")).ok));

  type Lit = "a" | "b";
  type Mix = "a" | 1;
  t("lit-ok", () => encode<Lit[]>(json, ["a", "b"]));
  t("mix-ok", () => encode<Mix[]>(json, ["a", 1]));
  t("mix-bad-str", () => encode<Mix[]>(json, ["z"] as unknown as Mix[]));
  t("mix-bad-num", () => encode<Mix[]>(json, [5] as unknown as Mix[]));
}

// 10. Module-scope with and __proto__
const modOffset = 10;
const modToNumber = (s: string): number => Number(s) + modOffset;

function runRemaining(): void {
  sec("remaining");
  type Mix = string | number | boolean;
  t("mix-s", () => String(decode<Mix>(json, '"x"')));
  t("mix-n", () => String(decode<Mix>(json, "1.5")));
  t("mix-b", () => String(decode<Mix>(json, "true")));
  t("mix-w", () => encode<Mix>(json, "x") + encode<Mix>(json, 2) + encode<Mix>(json, false));
  t("mix-cbor", () => String(decode<Mix>(cbor, encode<Mix>(cbor, 7))));
  t("mix-cbor-bytes", () => hex(encode<Mix>(cbor, 7)) + " " + typeof decode<Mix>(cbor, bytes("07")));
  t("mixnull", () => String(decode<string | number | boolean | null>(json, "null")));

  type R = { fullName: string } | null;
  const r = decode<R>(json, '{"full_name":"Ben"}', { renameAll: "snake_case" });
  console.log(r === null ? "null" : r.fullName);
  console.log(encode<R>(json, { fullName: "Ann" }, { renameAll: "snake_case" }));
  type D = { kind: "a"; fooBar: number } | { kind: "b"; bazQux: string };
  const d = decode<D>(json, '{"kind":"a","foo_bar":3}', { renameAll: "snake_case" });
  console.log(d.kind === "a" ? d.fooBar : -1);
  console.log(encode<D>(json, { kind: "b", bazQux: "z" }, { renameAll: "snake_case" }));

  interface U { a: number | undefined; b?: number }
  const u0 = decode<U>(json, "{}");
  console.log(Object.keys(u0).join(","), "a" in u0, "b" in u0);
  const u1 = decode<U>(json, '{"a":1,"b":2}');
  console.log(Object.keys(u1).join(","), u1.a, u1.b);

  for (const text of ['""', '"  "', '"0x10"', '"0b1"', '" 7"', '"1_0"']) console.log(text, safeDecode<bigint>(json, text).ok);
  for (const text of ['"0"', '"-0"', '"+5"', '"123456789012345678901"']) console.log(text, String(decode<bigint>(json, text)));

  const local = decode<{ x: number }>(json, '{"x":"7"}', { with: { x: { fromWire: (s: string): number => { const tmp = Number(s); return tmp + modOffset; } } } });
  console.log(local.x + decode<{ x: number }>(json, '{"x":"1"}', { with: { x: { fromWire: modToNumber } } }).x);

  const keysOf = (v: unknown): string => Object.keys(v as Record<string, unknown>).join(",");
  console.log(keysOf(decode<Record<string, unknown>>(json, '{"__proto__":{"a":1},"x":2}')));
  console.log(keysOf(decode<unknown>(json, '{"__proto__":{"a":1},"x":2}')));
  console.log(keysOf(decode<unknown>(yaml, '__proto__:\n  a: 1\nx: 2\n')));
  console.log(keysOf(decode<unknown>(toml, 'x = 2\n[__proto__]\na = 1\n')));
}

// 11. a union whose discriminant is renamed reads back what it wrote
function runRenamedDiscriminant(): void {
  sec("renamed-discriminant");
  type E = { eventType: "a"; itemCount: number } | { eventType: "b"; userName: string };
  const show = (e: E): string => e.eventType === "a" ? "a " + e.itemCount : "b " + e.userName;
  const a: E = { eventType: "a", itemCount: 3 };
  const b: E = { eventType: "b", userName: "Ann" };
  t("snake-wire", () => encode<E>(json, a, { renameAll: "snake_case" }) + encode<E>(json, b, { renameAll: "snake_case" }));
  t("snake-a", () => show(decode<E>(json, encode<E>(json, a, { renameAll: "snake_case" }), { renameAll: "snake_case" })));
  t("snake-b", () => show(decode<E>(json, encode<E>(json, b, { renameAll: "snake_case" }), { renameAll: "snake_case" })));
  // Text an earlier compiler wrote; the discriminant need not come first.
  t("stored", () => show(decode<E>(json, '{"event_type":"a","item_count":3}', { renameAll: "snake_case" })) + " "
    + show(decode<E>(json, '{"user_name":"Ann","event_type":"b"}', { renameAll: "snake_case" })));
  t("explicit", () => show(decode<E>(json, encode<E>(json, b, { rename: { eventType: "t" } }), { rename: { eventType: "t" } })));
  t("cbor-wire", () => hex(encode<E>(cbor, a, { renameAll: "snake_case" })));
  t("cbor", () => show(decode<E>(cbor, encode<E>(cbor, a, { renameAll: "snake_case" }), { renameAll: "snake_case" })));
  const c = codec<E>(json, { renameAll: "kebab-case" });
  t("codec", () => show(c.decode(c.encode(b))));
  type N = { opCode: 1; x: number } | { opCode: 2; y: number };
  t("number", () => {
    const n = decode<N>(cbor, encode<N>(cbor, { opCode: 2, y: 9 }, { renameAll: "snake_case" }), { renameAll: "snake_case" });
    return n.opCode === 2 ? "2 " + n.y : "1";
  });
  // Neither an unknown value nor the unrenamed spelling selects an arm.
  t("unknown", () => String(safeDecode<E>(json, '{"event_type":"z","item_count":3}', { renameAll: "snake_case" }).ok));
  t("unrenamed", () => String(safeDecode<E>(json, '{"eventType":"a","item_count":3}', { renameAll: "snake_case" }).ok));
  t("plain", () => show(decode<E>(json, encode<E>(json, a))));
  // Every message names the key the text has, and the last of two equal keys counts, as in JSON.parse.
  const fails = (text: string, unknown: "preserve" | "ignore" | "deny"): string => {
    const r = unknown === "deny" ? safeDecode<E>(json, text, { renameAll: "snake_case", unknownFields: "deny" })
      : unknown === "ignore" ? safeDecode<E>(json, text, { renameAll: "snake_case", unknownFields: "ignore" })
      : safeDecode<E>(json, text, { renameAll: "snake_case" });
    return r.ok ? show(r.value) : r.error.path + " " + r.error.expected;
  };
  t("missing", () => fails('{"event_type":"a"}', "preserve"));
  t("mistyped", () => fails('{"event_type":"a","item_count":"x"}', "preserve"));
  t("extra-deny", () => fails('{"event_type":"a","item_count":3,"extra":1}', "deny"));
  t("storage-deny", () => fails('{"event_type":"a","item_count":3,"itemCount":4}', "deny"));
  t("storage-ignore", () => fails('{"event_type":"a","item_count":3,"itemCount":4}', "ignore"));
  t("storage-preserve", () => fails('{"event_type":"a","item_count":3,"itemCount":4}', "preserve"));
  // A dynamic key spelled like a member's wire name: both cannot be written, and neither may be lost.
  interface Open { fooBar: string; [k: string]: string }
  interface Closed { fooBar: string }
  const open: Open = { fooBar: "x", foo_bar: "y", z: "1" };
  const kept = decode<Closed>(json, '{"fooBar":"x","foo_bar":"y"}');
  t("collide-index", () => encode<Open>(json, open, { renameAll: "snake_case" }));
  t("collide-kept", () => encode<Closed>(json, kept, { renameAll: "snake_case" }));
  t("collide-none", () => encode<Open>(json, open) + encode<Closed>(json, kept) + encode<Closed>(json, kept, { renameAll: "snake_case", unknownFields: "ignore" }));
  t("twice", () => fails('{"event_type":"a","item_count":3,"item_count":4}', "deny"));
}

// 12. options of a union serve every branch; a converter is used in each branch
function runUnionOptions(): void {
  sec("union-options");
  type U = { kind: "a"; x: number; tags: string[] } | { kind: "b"; x: number; tags: string[] };
  t("default-a", () => String(decode<U>(json, '{"kind":"a","tags":[]}', { defaults: { x: 7 } }).x));
  t("default-b", () => String(decode<U>(json, '{"kind":"b","tags":[]}', { defaults: { x: -7 } }).x));
  t("default-own", () => {
    const read = (kind: string): U => decode<U>(json, '{"kind":"' + kind + '","x":1}', { defaults: { tags: ["q"] } });
    const first = read("a");
    first.tags.push("r");
    return first.tags.join("") + " " + read("a").tags.join("") + " " + read("b").tags.join("");
  });
  const b: U = { kind: "b", x: 5, tags: [] };
  t("with-wire", () => encode<U>(json, b, { with: { x: { fromWire: (s: string): number => Number(s), toWire: (n: number): string => String(n) } } }));
  t("with", () => {
    const u = decode<U>(json, '{"kind":"b","x":"5","tags":[]}', { with: { x: { fromWire: (s: string): number => Number(s), toWire: (n: number): string => String(n) } } });
    return u.kind + (u.x + 1);
  });
  t("with-reference", () => String(decode<U>(json, '{"kind":"a","x":"5","tags":[]}', { with: { x: { fromWire: modToNumber } } }).x));
  // a function with its own 'this' is not a capture
  t("own-this", () => String(decode<{ x: number }>(json, '{"x":"7"}', { with: { x: { fromWire: (s: string): number => {
    class Add { k = 3; to(n: number): number { return n + this.k; } }
    return new Add().to(Number(s));
  } } } }).x));
}

runMatrix();
runCustomFormat();
runUtf8Wide();
runFieldErrors();
runSurrogates();
runIf76UnionWriter();
runDictWithDeclaredMembers();
runMapKeys();
runCborIntUnion();
runS10Literals();
runRemaining();
runRenamedDiscriminant();
runUnionOptions();
`;

function verifyAllSections(sections, modeLabel) {
  assert.deepEqual(sections.get("matrix"), [
    JSON.stringify({ x: 3, y: "ok" }), '3 {"x":3,"y":"ok"}', "4", "5", "3", "3", "false", '{"x":1,"y":"2"}',
    "Ben 42 undefined [ 'fullName', 'age' ]", '{"name":"Ben","age":42}', "false",
    "24", '{"x":"23"}', "$.servers[1].http_port", "1", '["hi"]', "false",
    "2 123456789012345678901n https://example.org/ 2 3",
    '{"bytes":"AQID","big":"123456789012345678901","site":"https://example.org/","flags":[1,2],"table":{"a":3}}',
    "123456789012345678901n", '{"x":1,"foo":[true,{"z":"y"}]}', JSON.stringify({ name: "Bob", age: 5 }),
  ], `${modeLabel}: matrix`);

  assert.deepEqual(sections.get("evaluation"), ["boom,outer,format,boom,outer,format,value,writer,finish,format,boom,outer"]);
  assert.deepEqual(sections.get("custom"), ["15 14", "15 14 21 calls 1"], `${modeLabel}: custom`);

  assert.deepEqual(sections.get("utf8-wide"), [
    [wideExpectedObj.a, wideExpectedObj.A, wideExpectedObj.π, wideExpectedObj.é, wideExpectedObj.n28].join(" "),
    "false", "$.n28 number 65",
  ], `${modeLabel}: utf8-wide`);

  assert.deepEqual(sections.get("field-errors"), [
    "SerdeError $.wire[1] number 4 $.wire[1] expected number at 4",
    "SerdeError $.other known field 2 $.other expected known field at 2",
    "SerdeError $.wire array 1 $.wire expected array at 1",
    "SerdeError $.wire[0].n number 5 $.wire[0].n expected number at 5",
    "SerdeError $.C string 3 $.C expected string at 3",
    "SerdeError $.id invalid 2 $.id expected invalid at 2",
    "SerdeError $ CBOR scalar 3 $ expected CBOR scalar at 3",
    "1", "decode,safeDecode,encode 1",
  ]);

  assert.deepEqual(sections.get("surrogates"), [
    "1 2 3",
    '{"0":1,"b":2}',
    '{"a":[1,true,null,"x"]}',
    '"fast" 7 ["a"]',
    "true $.nums[1] number",
    "true $ number",
  ], `${modeLabel}: surrogates`);

  assert.deepEqual(sections.get("if76-union-writer"), [
    "arr-ok " + JSON.stringify([1, 2]),
    "arr-str " + JSON.stringify(["a", "b"]),
    "arr-empty " + JSON.stringify([]),
    "arr-bad threw true",
    "disc-a " + JSON.stringify({ kind: "a", x: 1 }),
    "disc-b " + JSON.stringify({ kind: "b", y: "z" }),
    "disc-bad threw true",
    "tag-bad threw true",
    "cbor-bad threw true",
  ], `${modeLabel}: if76-union-writer`);

  const wide = { tag: "t", x: "1", y: "2" }, sub = { tag: "t", x: "1" }, wm = { n: 1, label: "L", w: 2, v: undefined };
  assert.deepEqual(sections.get("dict-extra"), [
    JSON.stringify({ tag: "t", x: "1", y: "2" }),
    JSON.stringify({ tag: "t", x: "1", y: "2" }) + " t 1 2",
    JSON.stringify({ tag: "only" }),
    JSON.stringify({ n: 1, label: "L", w: 2, z: "s" }),
    JSON.stringify({ n: 1, w: 2, z: "s" }),
    JSON.stringify(wide), cborRef(wide), JSON.stringify(sub), cborRef(sub), JSON.stringify(sub),
    cborRef({ tag: "only" }), JSON.stringify(wm), cborRef(wm), cborRef({ n: 1, w: 2 }), JSON.stringify(wide),
  ], `${modeLabel}: dict-extra`);

  assert.deepEqual(sections.get("map-keys"), [
    JSON.stringify(Object.fromEntries([["b", 2], ["a", 1]])),
    "3",
    JSON.stringify({ q: 5 }),
    "map-ok 1",
    "map-badkey false",
    "map-plain 1",
    'map-write-ok {"b":2}',
    'map-write-bad THROW SerdeError: $.zz expected map key "a" | "b" at 0',
  ], `${modeLabel}: map-keys`);

  const rfcRows = [
    ["00", "number", "0"], ["1818", "number", "24"], ["182a", "number", "42"], ["1903e8", "number", "1000"],
    ["1a000f4240", "number", "1000000"], ["20", "number", "-1"], ["3903e7", "number", "-1000"], ["f93e00", "number", "1.5"],
    ["fb3ff199999999999a", "number", "1.1"], ["6161", "string", "a"],
  ];
  assert.deepEqual(sections.get("cbor-int-union"), [
    ...rfcRows.map(([h, ty, s]) => `${h} ${ty} ${s} ${h}`),
    "42",
    "42 null",
  ], `${modeLabel}: cbor-int-union`);

  const failLit = "THROW SerdeError: $ expected a value matching a union arm (literal) at 0";
  assert.deepEqual(sections.get("s10-literals"), [
    "l1-cbor 2", "l1-cbor-float 2", "l1-json 2", "l1-bad false",
    "l2-a a", "l2-1 1", "l2-t true", "l2-bad false", "l2-badstr false",
    "op-json2 b=5", "op-json1 a=s", "op-cbor2 b=5", "op-cbor1 a=s", "op-cbor-bad false",
    "lit-ok " + JSON.stringify(["a", "b"]),
    "mix-ok " + JSON.stringify(["a", 1]),
    "mix-bad-str " + failLit,
    "mix-bad-num " + failLit,
  ], `${modeLabel}: s10-literals`);

  const w = JSON.stringify("x") + JSON.stringify(2) + JSON.stringify(false);
  const u0Ref = { a: undefined }, u1Ref = { a: 1, b: 2 };
  const badBig = ['""', '"  "', '"0x10"', '"0b1"', '" 7"', '"1_0"'].map((x) => x + " false");
  const goodBig = [["0", "0"], ["-0", "0"], ["+5", "5"], ["123456789012345678901", "123456789012345678901"]].map(([x, y]) => `"${x}" ${BigInt(y)}`);
  const protoJson = Object.keys(JSON.parse('{"__proto__":{"a":1},"x":2}')).join(",");
  assert.equal(protoJson, "__proto__,x");
  assert.deepEqual(sections.get("remaining"), [
    "mix-s x", "mix-n 1.5", "mix-b true", "mix-w " + w, "mix-cbor 7", "mix-cbor-bytes 07 number", "mixnull null",
    "Ben", JSON.stringify({ full_name: "Ann" }), "3", JSON.stringify({ kind: "b", baz_qux: "z" }),
    Object.keys(u0Ref).join(",") + " " + ("a" in u0Ref) + " " + ("b" in u0Ref),
    Object.keys(u1Ref).join(",") + " 1 2",
    ...badBig,
    ...goodBig,
    "28",
    protoJson, protoJson, protoJson, "x,__proto__",
  ], `${modeLabel}: remaining`);

  const wireA = { event_type: "a", item_count: 3 }, wireB = { event_type: "b", user_name: "Ann" };
  assert.deepEqual(sections.get("renamed-discriminant"), [
    "snake-wire " + JSON.stringify(wireA) + JSON.stringify(wireB), "snake-a a 3", "snake-b b Ann", "stored a 3 b Ann",
    "explicit b Ann", "cbor-wire " + cborRef(wireA), "cbor a 3", "codec b Ann", "number 2 9",
    "unknown false", "unrenamed false", "plain a 3",
    "missing $.item_count number", "mistyped $.item_count number", "extra-deny $.extra known field", "storage-deny $.itemCount known field",
    "storage-ignore a 3", "storage-preserve $.itemCount non-conflicting extension key",
    "collide-index THROW SerdeError: $.foo_bar expected non-conflicting extension key at 0",
    "collide-kept THROW SerdeError: $.foo_bar expected non-conflicting extension key at 0",
    "collide-none " + JSON.stringify({ fooBar: "x", foo_bar: "y", z: "1" }) + JSON.stringify({ fooBar: "x", foo_bar: "y" }) + JSON.stringify({ foo_bar: "x" }), "twice a 4",
  ], `${modeLabel}: renamed-discriminant`);

  assert.deepEqual(sections.get("union-options"), [
    "default-a 7", "default-b -7", "default-own qr q q",
    "with-wire " + JSON.stringify({ kind: "b", x: "5", tags: [] }), "with b6", "with-reference 15",
    "own-this 10",
  ], `${modeLabel}: union-options`);
}

for (const release of [false, true]) {
  const modeLabel = release ? "release" : "dev";
  test(`lith:serde full runtime matrix (formats, unions, CBOR RFC 8949, Map keys, options, __proto__) [${modeLabel}]`, (t) => {
    const sections = executeSections(t, batchedProgram, release);
    verifyAllSections(sections, modeLabel);
  });
}

test("release emits one field handler and one missing-field check for 30 required fields", async () => {
  const fields = Array.from({ length: 30 }, (_, i) => `f${i}: number`).join(";");
  const fe = await compileSource(`
    import { codec, json } from "lith:serde";
    interface Row { ${fields} }
    const reader = codec<Row>(json);
    console.log(reader.decode("{}").f0);
  `, { stdClosure: true }, {}, undefined, ["esnext", "lith.web", "lith"]);
  const hir = fe.hirModules.get("demo:main.ts");
  const names = Array.from({ length: hir.declCount }, (_, i) => hir.getDecl(i).declPath);
  assert.equal(names.filter(n => /^__readJson\$/.test(n)).length, 2, "Row and one shared number reader");
  assert.equal(names.filter(n => /^__writeSerde\$/.test(n)).length, 0, "no writer for a private decode-only codec");

  const units = emitDevUnits(fe, { layoutHash: 1n, layoutSymbol: "lith_layout_v1", abi: checkoutAbi }, releaseLowering());
  const lines = key => units.find(u => u.name === sym.moduleUnit(key)).llText.split("\n");
  const main = lines("demo:main.ts");
  for (const def of ["std:src/lith/serde-api.ts#__fieldError", "std:src/lith/serde-json.ts#__jsonMissingField"]) {
    const symbol = sym.fn(def);
    assert.equal(main.filter(line => line.includes("call ") && line.includes(symbol)).length, 1, def);
  }
  const cursor = "std:src/lith/serde-cursor.ts";
  const fail = sym.fn(cursor + "#failSerde");
  const definitions = lines(cursor).filter(line => line.startsWith("define ") && line.includes(fail));
  assert.equal(definitions.length, 1);
  assert.match(definitions[0], /\bcold noinline\b/);
  const handler = main.findIndex(line => line.includes("call ") && line.includes(sym.fn("std:src/lith/serde-api.ts#__fieldError")));
  const start = main.findLastIndex((line, i) => i < handler && line.startsWith("define "));
  const reader = main.slice(start, main.indexOf("}", handler));
  assert.ok(reader.length > 0);
  assert.ok(!reader.some(line => line.includes(fail) || line.includes("lithrt_string_concat")));
});

test("generated public declarations retain overloads and the read-only formats", async () => {
  const text = (await generateModulesDts()).split('declare module "lith:serde" {')[1].split("\n}")[0];
  assert.equal(text.match(/function codec</g)?.length, 3);
  assert.match(text, /const yaml: DecodeFormat<TextInput>/);
  assert.match(text, /const dotenv: DecodeFormat<TextInput>/);
  assert.match(text, /interface SerdeReader/);
  assert.match(text, /interface SerdeWriter/);
});

for (const [label, src, reason] of [
  ["dynamic options", `
    import { json, decode, type CodecOptions } from "lith:serde";
    interface Row { x: number; y: number }
    export function read(input: string, options: CodecOptions<Row>) { return decode<Row>(json, input, options); }
  `, /static object literals/],
  ["duplicate keys", `
    import { json, decode } from "lith:serde";
    interface Row { x: number; y: number }
    export function read(input: string) { return decode<Row>(json, input, { rename: { x: "y" } }); }
  `, /duplicate wire key/],
  ["required skip", `
    import { json, decode } from "lith:serde";
    interface Row { x: number; y: number }
    export function read(input: string) { return decode<Row>(json, input, { skip: ["x"] }); }
  `, /skip requires optional/],
  ["yaml writer", `
    import { yaml, encode } from "lith:serde";
    interface Row { x: number; y: number }
    export function write() { return encode<Row>(yaml, { x: 1, y: 2 }); }
  `, /overload|writer|assignable/],
  ["dotenv writer", `
    import { dotenv, encode } from "lith:serde";
    interface Row { x: number; y: number }
    export function write() { return encode<Row>(dotenv, { x: 1, y: 2 }); }
  `, /overload|writer|assignable/],
  ["IF76-4 Map<number, string> encode", `
    import { json, encode } from "lith:serde";
    console.log(encode<Map<number, string>>(json, new Map<number, string>([[1, "a"]])));
  `, /Map key type must be string/],
  ["IF76-4 Map<number, string> decode", `
    import { json, decode } from "lith:serde";
    console.log(decode<Map<number, string>>(json, '{"1":"a"}'));
  `, /Map key type must be string/],
  ["local-capturing with converter", `
    import { json, decode } from "lith:serde";
    function f(k: number): number {
      return decode<{ x: number }>(json, '{"x":"7"}', { with: { x: { fromWire: (s: string): number => Number(s) + k } } }).x;
    }
    console.log(f(1));
  `, /TSS0016.*with\.x\.fromWire captures local variable 'k'/],
  ["a converter using a function of the enclosing function", `
    import { json, decode } from "lith:serde";
    function f(k: number): number {
      function add(s: string): number { return Number(s) + k; }
      return decode<{ x: number }>(json, '{"x":"7"}', { with: { x: { fromWire: add } } }).x;
    }
    console.log(f(1));
  `, /TSS0016.*with\.x\.fromWire captures local variable 'add'/],
  ["a converter using a class of the enclosing function", `
    import { json, decode } from "lith:serde";
    function f(): number {
      class Box { static n = 1; }
      return decode<{ x: number }>(json, '{"x":"7"}', { with: { x: { fromWire: (s: string): number => Number(s) + Box.n } } }).x;
    }
    console.log(f());
  `, /TSS0016.*with\.x\.fromWire captures local variable 'Box'/],
  ["converter using the method's this", `
    import { json, decode } from "lith:serde";
    class Reader { offset = 3; read() { return decode<{ x: number }>(json, '{"x":"7"}', { with: { x: { fromWire: (s: string): number => Number(s) + this.offset } } }).x; } }
    console.log(new Reader().read());
  `, /TSS0016.*with\.x\.fromWire captures 'this'/],
  ["converter using it in an inner arrow", `
    import { json, decode } from "lith:serde";
    class Reader { offset = 3; read() { return decode<{ x: number }>(json, '{"x":"7"}', { with: { x: { fromWire: (s: string): number => [Number(s)].map(n => n + this.offset)[0]! } } }).x; } }
    console.log(new Reader().read());
  `, /TSS0016.*with\.x\.fromWire captures 'this'/],
  ["converter using super", `
    import { json, decode } from "lith:serde";
    class Base { add(n: number): number { return n + 1; } }
    class Reader extends Base { read() { return decode<{ x: number }>(json, '{"x":"7"}', { with: { x: { fromWire: (s: string): number => super.add(Number(s)) } } }).x; } }
    console.log(new Reader().read());
  `, /TSS0016.*with\.x\.fromWire captures 'super'/],
  ["a converter on the discriminant, decode", `
    import { json, decode } from "lith:serde";
    type U = { kind: "a"; x: number } | { kind: "b"; y: number };
    console.log(decode<U>(json, '{"kind":"A","x":1}', { with: { kind: { fromWire: (s: string): "a" => "a" } } }).kind);
  `, /TSS0016.*with\.kind: the field selects the union branch/],
  ["a converter on the discriminant, encode", `
    import { json, encode } from "lith:serde";
    type U = { kind: "a"; x: number } | { kind: "b"; y: number };
    export const text = (u: U): string => encode<U>(json, u, { with: { kind: { fromWire: (s: string): "a" => "a", toWire: (k: "a" | "b"): string => k.toUpperCase() } } });
  `, /TSS0016.*with\.kind: the field selects the union branch/],
]) {
  test("reject " + label, async () => {
    await assert.rejects(
      compileSource(src, { stdClosure: true }, {}, undefined, ["esnext", "lith.web", "lith"]),
      reason,
    );
  });
}

test("every unsupported call site is reported on its own line without aborting early", async () => {
  const src = [
    'import { json, decode } from "lith:serde";',
    "interface W { a: Map<number, string> }",
    "interface V { b: Map<number, string> }",
    'console.log(decode<W>(json, "{}"));',
    'console.log(decode<W>(json, "{}"));',
    'console.log(decode<V>(json, "{}"));',
  ].join("\n");
  let thrown;
  try {
    await compileSource(src, { stdClosure: true }, {}, undefined, ["esnext", "lith.web", "lith"]);
  } catch (e) {
    thrown = e;
  }
  assert.ok(thrown, "expected compileSource to reject 3 unsupported Map<number, string> sites");
  const jsonText = String(thrown.message).replace(/^frontend failed: /, "");
  const diags = JSON.parse(jsonText).filter((d) => d.code === "TSS0016" && /Map key type must be string/.test(d.message));
  assert.deepEqual(diags.map((d) => d.line), [4, 5, 6]);
});

async function rejection(src) {
  let thrown;
  try {
    await compileSource(src, { stdClosure: true }, {}, undefined, ["esnext", "lith.web", "lith"]);
  } catch (e) {
    thrown = e;
  }
  assert.ok(thrown, "expected compileSource to reject the program");
  return JSON.parse(String(thrown.message).replace(/^frontend failed: /, ""));
}

test("module initializer block and catch bindings cannot escape to generated converters", async () => {
  const diags = await rejection(`import { json, decode } from "lith:serde";
if (true) {
  const offset = 10;
  console.log(decode<{ x: number }>(json, '{"x":"5"}', {
    with: { x: { fromWire: (s: string) => Number(s) + offset } },
  }).x);
}
try { throw 1; } catch (cause) {
  console.log(decode<{ x: number }>(json, '{"x":"5"}', {
    with: { x: { fromWire: (s: string) => Number(s) + Number(cause) } },
  }).x);
}`);
  const text = diags.map((d) => d.message).join("\n");
  for (const name of ["offset", "cause"]) assert.ok(text.includes("captures local variable '" + name + "'"), text);
});

test("a rejected parent leaves its valid child available to subsequent expansion", async () => {
  const diags = await rejection(`import { json, decode } from "lith:serde";
interface Child { id: number }
interface Bad { first: Child; next: Map<number, string> }
console.log(decode<Bad>(json, "{}"));
console.log(decode<Child>(json, '{"id":4}').id);
console.log(decode<Bad>(json, "{}"));`);
  assert.deepEqual(diags.filter((d) => d.code === "TSS0016").map((d) => d.line), [4, 6]);
  assert.equal(diags.length, 2, JSON.stringify(diags));
});

for (const mode of ["dev", "release"]) test("Serde through barrels " + mode, t => {
  const dir = mkdtempSync(join(tmpdir(), "serde-barrel-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "a.ts"), 'export { decode, json } from "lith:serde";');
  writeFileSync(join(dir, "b.ts"), 'export { decode, json } from "./a.js";');
  writeFileSync(join(dir, "ns.ts"), `
    import * as serde from "./b.js";
    export function viaNamespace() { return serde.decode<number>(serde.json, "8"); }
  `);
  const file = join(dir, "main.ts"), exe = join(dir, "main");
  writeFileSync(file, `
    import { viaNamespace } from "./ns.js";
    import { decode, json } from "./b.js";
    import { decode as once } from "./a.js";
    console.log(once<number>(json, "6"), decode<number>(json, "7"), viaNamespace());
  `);
  buildProgram([file, "-o", exe, "--" + mode]);
  assert.equal(run(exe), "6 7 8");
});

test("a converter may declare and call functions of its own", async () => {
  await compileSource(`
    import { json, decode } from "lith:serde";
    console.log(decode<{ x: number }>(json, '{"x":"7"}', { with: { x: { fromWire: (s: string): number => { function one(): number { return 1; } return Number(s) + one(); } } } }).x);
  `, { stdClosure: true }, {}, undefined, ["esnext", "lith.web", "lith"]);
});
