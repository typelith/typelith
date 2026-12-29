// The TS half of tests/bincode_le.rs: for every case line {"s": schema, "v": value, "b": hex} it composes
// the Bincode-LE combinators the way `lith bindgen` composes them for a declared type, encodes the value (written to the
// output file, one hex line per case, for the Rust side to compare and decode with bincode), decodes bincode's bytes
// back and checks the value and its re-encoding. Exits 1 on the first disagreement.
//   node bincode-le.mjs <cases.jsonl> <out.txt>
// Imported (packages/compiler/test/bindgen-bincode.test.mjs, for the shared vectors of tests/vectors.rs) it only exports
// the case reader: `codec`, `checkCase`, `same`, `hex`, `unhex`.
import { readFileSync, writeFileSync } from "node:fs";
import * as B from "../../packages/compiler/src/bindgen/bincode-le.ts";

const SCALARS = {
  bool: [B.writeBool, B.readBool, 1], u8: [B.writeU8, B.readU8, 1], u16: [B.writeU16, B.readU16, 2],
  u32: [B.writeU32, B.readU32, 4], u64: [B.writeU64, B.readU64, 8], i8: [B.writeI8, B.readI8, 1],
  i16: [B.writeI16, B.readI16, 2], i32: [B.writeI32, B.readI32, 4], i64: [B.writeI64, B.readI64, 8],
  f32: [B.writeF32, B.readF32, 4], f64: [B.writeF64, B.readF64, 8], str: [B.writeStr, B.readStr, 8],
  bytes: [B.writeBytes, B.readBytes, 8],
};

/** { write, read, min, parse } of a schema: min = least wire bytes, parse = the JSON form → the TS value. */
export function codec(s) {
  if (typeof s === "string") {
    const [write, read, min] = SCALARS[s];
    return { write, read, min, parse: scalarParser(s) };
  }
  const [kind, a, b] = s;
  if (kind === "opt") {
    const e = codec(a);
    return { write: (w, v) => B.writeOpt(w, v, e.write), read: (r) => B.readOpt(r, e.read), min: 1, parse: (j) => (j === null ? undefined : e.parse(j)) };
  }
  if (kind === "arr") {
    const e = codec(a);
    return { write: (w, v) => B.writeArr(w, v, e.write), read: (r) => B.readArr(r, e.min, e.read), min: 8, parse: (j) => j.map(e.parse) };
  }
  if (kind === "map") {
    const k = codec(a), v = codec(b);
    return {
      write: (w, m) => B.writeMap(w, m, k.write, v.write), read: (r) => B.readMap(r, k.min + v.min, k.read, v.read), min: 8,
      parse: (j) => new Map(j.map(([x, y]) => [k.parse(x), v.parse(y)])),
    };
  }
  if (kind === "tuple") {
    const fs = a.map(codec);
    return {
      write: (w, v) => fs.forEach((f, i) => f.write(w, v[i])), read: (r) => fs.map((f) => f.read(r)),
      min: fs.reduce((n, f) => n + f.min, 0), parse: (j) => j.map((x, i) => fs[i].parse(x)),
    };
  }
  if (kind === "enum") {
    const vs = a.map((fields) => fields.map(codec));
    return {
      write: (w, v) => { B.writeTag(w, v.t); vs[v.t].forEach((f, i) => f.write(w, v.f[i])); },
      read: (r) => {
        const t = B.readTag(r);
        if (t >= vs.length) throw new RangeError("bincode: invalid enum tag " + t);
        return { t, f: vs[t].map((f) => f.read(r)) };
      },
      min: 4 + Math.min(...vs.map((fs) => fs.reduce((n, f) => n + f.min, 0))),
      parse: (j) => ({ t: j.t, f: j.f.map((x, i) => vs[j.t][i].parse(x)) }),
    };
  }
  throw new Error("unknown schema " + JSON.stringify(s));
}

function bits(text, width) {
  const view = new DataView(new ArrayBuffer(8));
  if (width === 4) {
    view.setUint32(0, parseInt(text, 16));
    return view.getFloat32(0);
  }
  view.setBigUint64(0, BigInt("0x" + text));
  return view.getFloat64(0);
}

function scalarParser(s) {
  switch (s) {
    case "u64": case "i64": return (j) => BigInt(j);
    case "f32": return (j) => bits(j.slice(4), 4);
    case "f64": return (j) => bits(j.slice(4), 8);
    case "bytes": return (j) => Uint8Array.from(j.match(/../g) ?? [], (h) => parseInt(h, 16));
    case "bool": case "str": return (j) => j;
    default: return (j) => Number(j);
  }
}

export const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
export const unhex = (text) => Uint8Array.from(text.match(/../g) ?? [], (h) => parseInt(h, 16));

export function same(a, b) {
  if (typeof a === "number") return typeof b === "number" && Object.is(a, b);
  if (a instanceof Uint8Array) return b instanceof Uint8Array && hex(a) === hex(b);
  if (a instanceof Map) return b instanceof Map && same([...a], [...b]);
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (a !== null && typeof a === "object") return b !== null && typeof b === "object" && a.t === b.t && same(a.f, b.f);
  return a === b;
}

/** One case line checked (the TS reader decodes bincode's bytes to the value, re-encoding gives them back); the TS bytes. */
export function checkCase(line, i) {
  const { s, v, b } = JSON.parse(line);
  const c = codec(s);
  const value = c.parse(v);
  const w = new B.Writer();
  c.write(w, value);
  const mine = hex(w.finish());
  const r = new B.Reader(unhex(b));
  const back = c.read(r);
  r.end();
  if (!same(back, value)) throw new Error(`case ${i}: the TS reader decodes bincode's bytes to another value (${JSON.stringify(s)})`);
  const again = new B.Writer();
  c.write(again, back);
  if (hex(again.finish()) !== b) throw new Error(`case ${i}: re-encoding the decoded value differs`);
  return mine;
}

if (import.meta.main) {
  const [input, output] = process.argv.slice(2);
  const out = readFileSync(input, "utf8").split("\n").filter(Boolean).map(checkCase);
  writeFileSync(output, out.join("\n") + "\n");
}
