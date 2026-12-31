import { Kind, Flag, type Plan, type PlanNode } from "@typelith/std/macros/serde/table.ts";
import {
  inputText, readNumeric, rethrowAt, fitBigInt, fitFloat, fitInteger, FieldTable, SerdeError, TokenReader, failSerde, type SerdeReader, type SerdeWriter,
  TAG_ARRAY, TAG_BOOL, TAG_BYTES, TAG_INT, TAG_MAP, TAG_NULL, TAG_NUMBER, TAG_STRING,
} from "@typelith/std/src/lith/serde-cursor.ts";
import { writeDynamic } from "@typelith/std/src/lith/serde-dynamic.ts";
import { cborReader, cborWriter } from "@typelith/std/src/lith/serde-cbor.ts";
import { dotenvReader, json5Reader } from "@typelith/std/src/lith/serde-text.ts";
import { tomlReader, tomlWriter, yamlReader } from "@typelith/std/src/lith/serde-config.ts";
import { JsonStringWriter, jsonReader } from "../json.ts";

export { FieldTable, SerdeError, TAG_ARRAY, TAG_BOOL, TAG_BYTES, TAG_INT, TAG_MAP, TAG_NULL, TAG_NUMBER, TAG_STRING };

type Format = { reader(input: any): SerdeReader; writer(): SerdeWriter<unknown> };
type Options = {
  defaults?: Record<string, unknown>;
  with?: Record<string, { fromWire(x: any): unknown; toWire(x: any): unknown }>;
};
function textReader(parse: (text: string) => SerdeReader) {
  return (input: string | Uint8Array) => parse(inputText(input));
}
export const json = { reader: /* @__PURE__ */ textReader(jsonReader), writer: () => new JsonStringWriter() };
export const json5 = { reader: /* @__PURE__ */ textReader(json5Reader), writer: () => new JsonStringWriter(false) };
export const cbor = { reader: cborReader, writer: cborWriter };
export const toml = { reader: /* @__PURE__ */ textReader(tomlReader), writer: tomlWriter };
export const yaml = { reader: /* @__PURE__ */ textReader(yamlReader) };
export const dotenv = { reader: /* @__PURE__ */ textReader(dotenvReader) };

// Keep named re-exports linkable. The plugin rejects every unplanned use.
export function codec(): never { throw new TypeError("codec requires a static type"); }
export function decode(): never { throw new TypeError("decode requires a static type"); }
export function encode(): never { throw new TypeError("encode requires a static type"); }
export function safeDecode(): never { throw new TypeError("safeDecode requires a static type"); }

function temporal(path: string) {
  const api = (globalThis as any).Temporal;
  if (!api) throw new Error("Temporal is unavailable in this browser");
  return api[path.slice("Temporal.".length)];
}
function mapKey(key: string, keys: string[] | null, reader?: SerdeReader) {
  if (keys && !keys.includes(key)) failSerde("$." + key, 'map key "' + keys.join('" | "') + '"', reader?.saveMark() ?? 0);
}
const empty = new FieldTable([]);
const layouts = new WeakMap<PlanNode, FieldTable>();
const conflict = "non-conflicting extension key";

// Read dynamic maps as data properties, including "__proto__". TokenReader can
// expose its raw scalar (e.g. dotenv text), CBOR instead dispatches by tag.
function dynamic(r: SerdeReader, literal = false): unknown {
  const tag = r.tag();
  if (tag === TAG_MAP) {
    const state = r.openMap(), entries: [string, unknown][] = [];
    while (r.mapNextField(state, empty) !== -2) entries.push([r.key(), dynamic(r)]);
    return Object.fromEntries(entries);
  }
  if (tag === TAG_ARRAY) {
    const state = r.openArray(), items = [];
    while (r.arrayNext(state)) items.push(dynamic(r));
    return items;
  }
  if (tag === TAG_INT && literal) return readNumeric(r);
  if (r instanceof TokenReader) return r.readAny();
  if (tag === TAG_NULL) return r.readNull();
  if (tag === TAG_BOOL) return r.readBool();
  if (tag === TAG_NUMBER) return r.readFloat(64);
  if (tag === TAG_INT) return r.readInteger();
  if (tag === TAG_BYTES) return r.readBytes();
  return r.readString();
}
type Width = Exclude<Extract<PlanNode, [typeof Kind.scalar, ...unknown[]]>[3], null>;
/** A number of a type of lith:scalar. */
function sized([kind, bits]: Width, r: SerdeReader, at: number): number | bigint {
  if (kind === "float") return fitFloat(r.readFloat(bits), at);
  const signed = kind === "signed";
  return bits === 64 ? fitBigInt(r.readInteger(bits, signed), signed, at) : fitInteger(r.readInteger(bits, signed), bits, signed, at);
}
function writeSized([kind, bits]: Width, w: SerdeWriter<unknown>, v: any): void {
  if (kind === "float") w.writeFloat(v, bits);
  else if (bits === 64) w.writeInteger(fitBigInt(v, kind === "signed", 0), bits, kind === "signed");
  else w.writeInteger(v, bits, kind === "signed");
}
function discriminant(r: SerdeReader, name: string) {
  const state = r.openMap(), layout = new FieldTable([name]);
  let value;
  for (;;) {
    const id = r.mapNextField(state, layout);
    if (id === -2) return value;
    if (id < 0 || ![TAG_STRING, TAG_NUMBER, TAG_INT, TAG_BOOL].includes(r.tag())) r.skip();
    else value = dynamic(r, true);
  }
}

export function __decode([[names, nodes], root]: Plan, format: Format, input: unknown, options?: Options) {
  const r = format.reader(input);
  const name = (i: number) => names[i]!;
  function read(id: number): unknown {
    const p = nodes[id]!;
    switch (p[0]) {
      case Kind.any: return dynamic(r);
      case Kind.bytes: return r.readBytes();
      case Kind.url: {
        const s = r.readString();
        try { return new URL(s); } catch { return failSerde("$", "URL", 0); }
      }
      case Kind.temporal: return temporal(p[1]).from(r.readString());
      case Kind.scalar: {
        const mark = p[2] === null && p[3] === null ? 0 : r.saveMark();
        if (p[3] !== null) return sized(p[3], r, mark);
        const v = p[1] === "number" ? r.readFloat(64) : p[1] === "string" ? r.readString() :
          p[1] === "boolean" ? r.readBool() : p[1] === "bigint" ? r.readInteger() : r.readNull();
        if (p[2] !== null && v !== p[2]) {
          r.restoreMark(mark);
          failSerde("$", String(p[2]), mark);
        }
        return v;
      }
      case Kind.nullable: return p[2] && r.tag() === TAG_NULL ? r.readNull() : read(p[1]);
      case Kind.union: {
        const tag = r.tag();
        for (const [code, arms, field, values] of p[1]) {
          if (code !== tag && !(tag === TAG_INT && code === TAG_NUMBER)) continue;
          if (arms.length === 1) return read(arms[0]!);
          const mark = r.saveMark();
          if (values) {
            const v = field < 0 ? dynamic(r, true) : discriminant(r, name(field));
            r.restoreMark(mark);
            const index = values.findIndex(x => x === v);
            if (index >= 0) return read(arms[index]!);
          } else {
            for (const arm of arms.slice(0, -1)) {
              try { return read(arm); } catch { r.restoreMark(mark); }
            }
            return read(arms.at(-1)!);
          }
        }
        return failSerde("$", p[2], r.saveMark());
      }
      case Kind.set: return new Set(read(p[1]) as unknown[]);
      case Kind.tuple: case Kind.array: {
        if (p[0] === Kind.array && p[2] && r.readF64Array) return r.readF64Array();
        const state = r.openArray(), list: unknown[] = [];
        const push = (item: number) => {
          try { list.push(read(item)); }
          catch (e) { rethrowAt(e, "$[" + list.length + "]", r.saveMark()); }
        };
        if (p[0] === Kind.array) while (r.arrayNext(state)) push(p[1]);
        else {
          for (const [item, required] of p[1]) {
            if (r.arrayNext(state)) push(item);
            else if (required) failSerde("$", "tuple", r.saveMark());
            else return list;
          }
          if (r.arrayNext(state)) failSerde("$", "tuple", r.saveMark());
        }
        return list;
      }
      case Kind.dict: case Kind.map: {
        const state = r.openMap(), map = new Map<string, unknown>();
        while (r.mapNextField(state, empty) !== -2) {
          const key = r.key();
          if (p[0] === Kind.map) mapKey(key, p[2], r);
          map.set(key, read(p[1]));
        }
        return p[0] === Kind.map ? map : Object.fromEntries(map);
      }
      case Kind.object: {
        const [, fields, mode, index, reserved] = p;
        const state = r.openMap();
        let layout = layouts.get(p);
        if (!layout) {
          layout = new FieldTable([...fields.map(f => name(f[3])), ...reserved.map(name)]);
          layouts.set(p, layout);
        }
        const seen = new Map<number, unknown>(), extra: [string, unknown][] = [];
        for (;;) {
          const i = r.mapNextField(state, layout);
          if (i === -2) break;
          const start = r.saveMark(), f = fields[i];
          if (!f) {
            if (mode === "ignore") r.skip();
            else if (mode === "deny") failSerde("$." + r.key(), "known field", start);
            else if (i >= 0) failSerde("$." + layout.names[i], conflict, start);
            else extra.push([r.key(), index < 0 ? dynamic(r) : read(index)]);
          } else if (f[2] & Flag.skip) r.skip();
          else try {
            const v = read(f[1]);
            const convert = f[2] & Flag.converted ? options!.with![name(f[0])]!.fromWire : undefined;
            seen.set(i, convert ? convert(v) : v);
          } catch (e) { rethrowAt(e, "$." + name(f[3]), start); }
        }
        const props: [string, unknown][] = [];
        for (const [i, [key, , flags, wire, required]] of fields.entries()) {
          if (!seen.has(i)) {
            if (required >= 0) failSerde("$." + name(wire), name(required), r.saveMark());
            if (flags & Flag.omit) continue;
            if (flags & Flag.defaulted) seen.set(i, structuredClone(options!.defaults![name(key)]));
          }
          props.push([name(key), seen.get(i)]);
        }
        return Object.fromEntries(props.concat(extra));
      }
    }
  }
  const result = read(root);
  r.finish();
  return result;
}

export function __safeDecode(plan: Plan, format: Format, input: unknown, options?: Options) {
  try { return { ok: true, value: __decode(plan, format, input, options) }; }
  catch (e) { return { ok: false, error: e instanceof SerdeError ? e : new SerdeError("$", String(e), 0) }; }
}

function tagOf(v: unknown) {
  return v === null ? TAG_NULL : typeof v === "boolean" ? TAG_BOOL : typeof v === "number" ? TAG_NUMBER :
    typeof v === "string" ? TAG_STRING : typeof v === "bigint" ? TAG_INT : Array.isArray(v) ? TAG_ARRAY :
    typeof v === "object" ? TAG_MAP : 0;
}
function noArm(what: string): never {
  return failSerde("$", "a value matching a union arm (" + what + ")", 0);
}

export function __encode([[names, nodes], , root]: Plan, format: Format, value: unknown, options?: Options) {
  const w = format.writer();
  const name = (i: number) => names[i]!;
  function scalar(kind: string, v: any) {
    if (kind === "null") w.writeNull();
    else if (kind === "boolean") w.writeBool(v);
    else if (kind === "number") w.writeFloat(v, 64);
    else if (kind === "bigint") w.writeInteger(v);
    else w.writeString(v);
  }
  function write(id: number, v: any, selected?: unknown): void {
    const p = nodes[id]!;
    switch (p[0]) {
      case Kind.bytes: return w.writeBytes(v);
      case Kind.temporal: temporal(p[1]); return w.writeString(v.toString());
      case Kind.url: return w.writeString(v.toString());
      case Kind.scalar:
        if (p[2] !== null && v !== p[2]) noArm("literal");
        if (p[3] !== null) return writeSized(p[3], w, v);
        return scalar(p[1], v);
      case Kind.nullable:
        if (p[3] && v === undefined) failSerde("$", "wire value", 0);
        if (p[2] && v === null) return w.writeNull();
        return write(p[1], v);
      case Kind.union: {
        if (p[3] && v === undefined) failSerde("$", "wire value", 0);
        const tag = p[1].length === 1 ? p[1][0]![0] : tagOf(v);
        for (const [code, arms, field, values] of p[1]) {
          if (code !== tag) continue;
          if (code !== TAG_ARRAY && code !== TAG_MAP) {
            if (values && !values.includes(v)) noArm("literal");
            return scalar(["", "null", "boolean", "number", "bigint", "string"][code]!, v);
          }
          if (arms.length === 1) return write(arms[0]!, v);
          if (code === TAG_ARRAY && !v.length) {
            w.beginArray(0);
            return w.endArray();
          }
          const selector = code === TAG_ARRAY ? tagOf(v[0]) : v[name(field)];
          const i = values!.indexOf(selector);
          if (i < 0) noArm(code === TAG_ARRAY ? "array element" : "object discriminant");
          return write(arms[i]!, v, selector);
        }
        return noArm("type tag");
      }
      case Kind.set: return write(p[1], Array.from(v));
      case Kind.tuple: case Kind.array:
        w.beginArray(v.length);
        if (p[0] === Kind.array) for (let i = 0; i < v.length; i++) write(p[1], v[i]);
        else for (const [i, [child]] of p[1].entries()) if (i < v.length) write(child, v[i]);
        return w.endArray();
      case Kind.dict: case Kind.map: {
        const keys: string[] = p[0] === Kind.map ? Array.from(v.keys()) : Object.keys(v);
        w.beginMap(p[0] === Kind.dict && p[2] ? -1 : keys.length);
        for (const key of keys) {
          if (p[0] === Kind.map) mapKey(key, p[2]);
          if (p[0] === Kind.dict && p[2]) {
            const item = v[key];
            if (item === undefined) continue;
            w.writeKey(key);
            write(p[1], item);
          } else {
            w.writeKey(key);
            write(p[1], p[0] === Kind.map ? v.get(key) : v[key]);
          }
        }
        return w.endMap();
      }
      case Kind.object: {
        const [, fields, mode, index, reserved, count, maySkip] = p;
        const snapshot = fields.map(([key, , flags]) => flags & Flag.selected ? selected : v[name(key)]);
        const keys: string[] = [], items: unknown[] = [];
        if (mode === "preserve" || index >= 0) {
          const names = reserved.map(name);
          for (const key of Object.keys(v)) {
            const position = names.indexOf(key);
            if (position >= count) failSerde("$." + key, conflict, 0);
            if (position < 0) keys.push(key);
          }
          if (index >= 0) for (const key of keys) items.push(v[key]);
        }
        const omit = (i: number) => (fields[i]![2] & Flag.omit) && snapshot[i] === undefined;
        w.beginMap(index >= 0 ? items.filter(x => !maySkip || x !== undefined).length + fields.filter((_, i) => !omit(i)).length :
          fields.some(f => f[2] & Flag.omit) ? -1 : fields.length + keys.length);
        for (const [i, [key, child, flags, wire]] of fields.entries()) {
          if (omit(i)) continue;
          const field = name(wire);
          if (w.writeKeyRaw && /^[a-zA-Z0-9_$-]+$/.test(field)) w.writeKeyRaw('"' + field + '":');
          else w.writeKey(field);
          const convert = flags & Flag.converted ? options!.with![name(key)]!.toWire : undefined;
          write(child, convert ? convert(snapshot[i]) : snapshot[i]);
        }
        for (const [i, key] of keys.entries()) {
          if (maySkip && items[i] === undefined) continue;
          w.writeKey(key);
          if (index >= 0) write(index, items[i]);
          else writeDynamic(w, v[key]);
        }
        return w.endMap();
      }
      case Kind.any: return writeDynamic(w, v);
    }
  }
  write(root, value);
  return w.finish();
}

export function __codec(plan: Plan, format: Format, options?: Options) {
  const result: Record<string, (input: unknown) => unknown> = {};
  if (plan[3] & 1) result.decode = input => __decode(plan, format, input, options);
  if (plan[3] & 2) result.safeDecode = input => __safeDecode(plan, format, input, options);
  if (plan[2] >= 0) result.encode = value => __encode(plan, format, value, options);
  return result;
}
