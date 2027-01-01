// All frontends feed version 1 documents to parseIr before closure and emission.
// Native metadata belongs to each platform emitter. The TS emitter uses only validated wire types.
// A cursor is a handle with a single async next() returning an optional value.

import { ANDROID_FIELDS } from "../fe/spec/package-manifest.ts";
export const SCALARS = ["bool", "i8", "i16", "i32", "i64", "u8", "u16", "u32", "u64", "f32", "f64"] as const;
export type Scalar = (typeof SCALARS)[number];
const MODES = ["async", "capture-before-return", "native-sync", "deferred"] as const;
export type CallbackMode = (typeof MODES)[number];

export type Type =
  | { readonly kind: "scalar"; readonly scalar: Scalar }
  | { readonly kind: "string" } | { readonly kind: "bytes" } | { readonly kind: "attachment" } | { readonly kind: "void" }
  | { readonly kind: "opt"; readonly of: Type }
  | { readonly kind: "array"; readonly of: Type }
  | { readonly kind: "map"; readonly key: Type; readonly value: Type }
  | { readonly kind: "ref"; readonly name: string }
  | { readonly kind: "callback"; readonly params: readonly Param[]; readonly returns: Type; readonly mode: CallbackMode };

/** Frontend-owned facts for the native-side emitter (flat: string / boolean values). */
export type Native = Readonly<Record<string, string | boolean>>;
export interface Param { readonly name: string; readonly type: Type; readonly native: Native }
export type Requires = Readonly<Record<string, readonly string[]>>;
export interface Fn {
  readonly name: string;
  readonly params: readonly Param[];
  readonly returns: Type;
  readonly thread: "any" | "main";
  readonly async: boolean;
  readonly requires: Requires;
  readonly native: Native;
}
export interface Method extends Fn { readonly static: boolean }
export interface Case { readonly name: string; readonly fields: readonly Param[]; readonly native: Native }
export type Decl =
  | { readonly kind: "struct"; readonly name: string; readonly fields: readonly Param[]; readonly native: Native }
  | { readonly kind: "enum"; readonly name: string; readonly cases: readonly Case[]; readonly methods: readonly Method[]; readonly native: Native }
  | { readonly kind: "class"; readonly name: string; readonly methods: readonly Method[]; readonly requires: Requires; readonly releaseOnMain: boolean; readonly cursor: boolean; readonly extends: string | undefined; readonly native: Native }
  | ({ readonly kind: "function" } & Fn);
export interface Ir { readonly platform: string; readonly module: string; readonly decls: readonly Decl[] }

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** Names a generated module declares itself (its helpers are `$`-prefixed, which no IR identifier is). */
const RESERVED = new Set(["installTransport", "PlatformError", "Handle", "BatchSlot", "Transport"]);
/** JS reserved words and the globals generated code uses: not usable as a parameter, declaration or case name of a generated module. */
const KEYWORDS = new Set(("break case catch class const continue debugger default delete do else enum export extends false finally " +
  "for function if import in instanceof new null return super switch this throw true try typeof var void while with yield let " +
  "static implements interface package private protected public await arguments eval undefined " +
  // globals a generated module's own code names
  "DataView Promise Map ReadonlyMap ReadonlyArray Array Uint8Array Error RangeError String Number BigInt Boolean Object Symbol " +
  "AsyncDisposable AsyncIterator IteratorResult").split(" "));

export function reservedDeclaration(name: string): boolean { return RESERVED.has(name) || name.endsWith("Batch"); }

export class IrError extends Error {}
/** A recoverable lowering refusal, as distinct from invalid IR. */
export class Unsupported extends Error {}
export type IrType = string | Readonly<Record<string, unknown>>;
export interface Projection<P extends string = string> {
  readonly doc: { version: 1; platform: P; module: string; decls: unknown[] };
  readonly skipped: readonly string[];
}

export interface IrParam { name: string; type: IrType }

export function projection<P extends string>(platform: P, module: string, decls: unknown[], skipped: readonly string[]): Projection<P> {
  return { doc: { version: 1, platform, module, decls }, skipped };
}

/** Frontends may roll back a partial declaration, but only unsupported input is recoverable. */
export function skipUnsupported(skipped: string[], at: string, error: unknown): void {
  if (!(error instanceof Unsupported)) throw error;
  skipped.push(`${at}: ${error.message}`);
}

/** Do not reserve the name until the frontend has finished lowering its signature. */
export function canDeclareMember(skipped: string[], taken: ReadonlySet<string>, cls: string, at: string, name: string): boolean {
  if (!isIdent(name)) skipped.push(`${at}: "${name}" is not an identifier`);
  else if (taken.has(name)) skipped.push(`${at}: "${name}" clashes with another member of ${cls}`);
  else return true;
  return false;
}

/** Sorted entries of the projected member, layout or enum table. */
export function tableRows(table: Readonly<Record<string, unknown>>, names: ReadonlySet<string>, members = false): string[] {
  return Object.keys(table).filter(k => names.has(members ? k.slice(k.indexOf(":") + 1, k.lastIndexOf(".")) : k))
    .sort().map(k => `  ${JSON.stringify(k)}: ${JSON.stringify(table[k])},`);
}

export function memberId(module: string, cls: string, member: string): string { return module + ":" + cls + "." + member; }

type Json = unknown;
function obj(v: Json, at: string): Record<string, Json> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new IrError(`${at}: expected an object`);
  return v as Record<string, Json>;
}
function list(v: Json, at: string): readonly Json[] {
  if (!Array.isArray(v)) throw new IrError(`${at}: expected an array`);
  return v;
}
function text(v: Json, at: string): string {
  if (typeof v !== "string" || v === "") throw new IrError(`${at}: expected a non-empty string`);
  return v;
}
/** `s` can name a declaration, member, case or parameter of a generated module. */
export function isIdent(s: string): boolean { return IDENT.test(s) && !KEYWORDS.has(s) && !RESERVED.has(s); }
/** One scope per generated signature. Keep legal spellings and reserve generated aliases too. */
export class ScopeNamer {
  private readonly used: Set<string>;
  constructor(reserved: readonly string[] = []) { this.used = new Set(reserved); }
  static safe(raw: string): string {
    const name = raw.replace(/[^A-Za-z0-9_]/g, "_");
    if (!name || /^[0-9]/.test(name)) return "_" + name;
    return isIdent(name) ? name : name + "_";
  }
  static parameters(raw: readonly (string | undefined)[], prefix = "arg"): string[] {
    const scope = new ScopeNamer(["self"]);
    return raw.map((name, i) => scope.claim(name ?? "", prefix + i));
  }
  claim(raw: string, fallback?: string): string {
    let name = fallback !== undefined && (!isIdent(raw) || this.used.has(raw)) ? fallback : ScopeNamer.safe(raw);
    while (this.used.has(name)) name += "_";
    this.used.add(name);
    return name;
  }
}

export function assertSupportedCallingConv(name: string, unsupported: boolean): void {
  if (unsupported) throw new IrError(name + ": requires a fixed C prototype (no VARARG)");
}

function ident(v: Json, at: string): string {
  const s = text(v, at);
  if (!IDENT.test(s) || KEYWORDS.has(s)) throw new IrError(`${at}: "${s}" is not an identifier (or is a reserved word)`);
  return s;
}
function native(v: Json, at: string): Native {
  if (v === undefined) return {};
  const o = obj(v, at);
  for (const [k, x] of Object.entries(o)) {
    if (!IDENT.test(k)) throw new IrError(`${at}: "${k}" is not a native key`);
    if (typeof x !== "string" && typeof x !== "boolean") throw new IrError(`${at}.${k}: a string or a boolean`);
  }
  return o as Native;
}
function only(o: Record<string, Json>, keys: readonly string[], at: string): void {
  for (const k of Object.keys(o)) if (!keys.includes(k)) throw new IrError(`${at}: unknown key "${k}"`);
}

/** Map keys have value equality on both sides of the wire. */
export function isMapKey(t: IrType): boolean {
  return t === "string" || (typeof t === "string" && (SCALARS as readonly string[]).includes(t) && t !== "f32" && t !== "f64");
}

function type(v: Json, at: string, param: boolean): Type {
  if (typeof v === "string") {
    if ((SCALARS as readonly string[]).includes(v)) return { kind: "scalar", scalar: v as Scalar };
    if (v === "string" || v === "bytes" || v === "attachment" || v === "void") return { kind: v };
    throw new IrError(`${at}: unknown type "${v}"`);
  }
  const o = obj(v, at);
  const keys = Object.keys(o);
  if (keys.length !== 1) throw new IrError(`${at}: a composite type has exactly one key`);
  const k = keys[0]!;
  if (k === "opt") {
    const of = type(o.opt, at + ".opt", false);
    if (of.kind === "opt") throw new IrError(`${at}: an optional of an optional is ambiguous on the wire (one u8 tag)`);
    return { kind: "opt", of: value(of, at + ".opt") };
  }
  if (k === "array") return { kind: "array", of: value(type(o.array, at + ".array", false), at + ".array") };
  if (k === "map") {
    const kv = list(o.map, at + ".map");
    if (kv.length !== 2) throw new IrError(`${at}.map: expected [key, value]`);
    const key = type(kv[0], at + ".map[0]", false);
    if (!isMapKey(key.kind === "scalar" ? key.scalar : key.kind))
      throw new IrError(`${at}.map[0]: a map key is a string or an integer / bool scalar`);
    return { kind: "map", key, value: value(type(kv[1], at + ".map[1]", false), at + ".map[1]") };
  }
  if (k === "ref") return { kind: "ref", name: ident(o.ref, at + ".ref") };
  if (k === "callback") {
    if (!param) throw new IrError(`${at}: a callback is a parameter only (not a field, element or result)`);
    const c = obj(o.callback, at + ".callback");
    only(c, ["params", "returns", "mode"], at + ".callback");
    const mode = c.mode === undefined ? "async" : text(c.mode, at + ".callback.mode");
    if (!(MODES as readonly string[]).includes(mode)) throw new IrError(`${at}.callback.mode: one of ${MODES.join(", ")}`);
    return { kind: "callback", params: params(c.params ?? [], at + ".callback.params", false),
      returns: c.returns === undefined ? { kind: "void" } : type(c.returns, at + ".callback.returns", false), mode: mode as CallbackMode };
  }
  throw new IrError(`${at}: unknown composite type "${k}"`);
}
function value(t: Type, at: string): Type {
  if (t.kind === "void") throw new IrError(`${at}: void is a result type only`);
  return t;
}
function params(v: Json, at: string, param: boolean): Param[] {
  const seen = new Set<string>();
  return list(v, at).map((p, i) => {
    const o = obj(p, `${at}[${i}]`);
    only(o, ["name", "type", "native"], `${at}[${i}]`);
    const name = ident(o.name, `${at}[${i}].name`);
    if (seen.has(name)) throw new IrError(`${at}: "${name}" twice`);
    seen.add(name);
    return { name, type: value(type(o.type, `${at}[${i}].type`, param), `${at}[${i}].type`), native: native(o.native, `${at}[${i}].native`) };
  });
}
function requires(v: Json, at: string): Requires {
  if (v === undefined) return {};
  const o = obj(v, at);
  const out: Record<string, readonly string[]> = {};
  for (const [k, xs] of Object.entries(o)) {
    if (ANDROID_FIELDS.some(key => key === k)) throw new IrError(at + "." + k + " belongs in package.json under lith.android");
    out[k] = list(xs, `${at}.${k}`).map((x, i) => text(x, `${at}.${k}[${i}]`));
  }
  return out;
}
function fn(o: Record<string, Json>, at: string, extra: readonly string[]): Fn {
  only(o, ["kind", "name", "params", "returns", "thread", "async", "requires", "native", ...extra], at);
  const thread = o.thread === undefined ? "any" : text(o.thread, at + ".thread");
  if (thread !== "any" && thread !== "main") throw new IrError(`${at}.thread: "any" or "main"`);
  if (o.async !== undefined && typeof o.async !== "boolean") throw new IrError(`${at}.async: a boolean`);
  return { name: ident(o.name, at + ".name"), params: params(o.params ?? [], at + ".params", true),
    returns: o.returns === undefined ? { kind: "void" } : type(o.returns, at + ".returns", false), thread,
    async: o.async === true, requires: requires(o.requires, at + ".requires"), native: native(o.native, at + ".native") };
}

function methodList(v: Json, at: string): Method[] {
  const methods = list(v ?? [], at + ".methods").map((m, j): Method => {
    const mo = obj(m, `${at}.methods[${j}]`);
    if (mo.static !== undefined && typeof mo.static !== "boolean") throw new IrError(`${at}.methods[${j}].static: a boolean`);
    return { ...fn(mo, `${at}.methods[${j}]`, ["static"]), static: mo.static === true };
  });
  if (new Set(methods.map(m => m.name)).size !== methods.length) throw new IrError(`${at}: duplicate method (overloads get distinct names)`);
  return methods;
}

/** The members of the runtime's `Handle`: a generated class may not give an instance method one of these names (nor any method `close` / `handle`). */
export const LEASE_MEMBERS: ReadonlySet<string> = new Set(["close", "handle", "transport", "live", "releaseOnMain"]);

/** Parses and validates a declaration document (the JSON value, already parsed). */
export function parseIr(doc: Json): Ir {
  const o = obj(doc, "ir");
  only(o, ["version", "platform", "module", "decls"], "ir");
  if (o.version !== 1) throw new IrError(`ir.version: expected 1`);
  const decls: Decl[] = list(o.decls, "ir.decls").map((d, i): Decl => {
    const at = `ir.decls[${i}]`;
    const x = obj(d, at);
    const kind = text(x.kind, at + ".kind");
    if (kind === "struct") {
      only(x, ["kind", "name", "fields", "native"], at);
      return { kind, name: ident(x.name, at + ".name"), fields: params(x.fields ?? [], at + ".fields", false), native: native(x.native, at + ".native") };
    }
    if (kind === "enum") {
      only(x, ["kind", "name", "cases", "methods", "native"], at);
      const cases = list(x.cases, at + ".cases").map((c, j): Case => {
        const co = obj(c, `${at}.cases[${j}]`);
        only(co, ["name", "fields", "native"], `${at}.cases[${j}]`);
        const fields = params(co.fields ?? [], `${at}.cases[${j}].fields`, false);
        if (fields.some(f => f.name === "kind")) throw new IrError(`${at}.cases[${j}]: "kind" is the discriminant`);
        return { name: ident(co.name, `${at}.cases[${j}].name`), fields, native: native(co.native, `${at}.cases[${j}].native`) };
      });
      if (cases.length === 0) throw new IrError(`${at}: an enum without cases has no value`);
      if (new Set(cases.map(c => c.name)).size !== cases.length) throw new IrError(`${at}: duplicate case`);
      return { kind, name: ident(x.name, at + ".name"), cases, methods: methodList(x.methods, at), native: native(x.native, at + ".native") };
    }
    if (kind === "class") {
      only(x, ["kind", "name", "methods", "requires", "cursor", "extends", "native"], at);
      const methods = methodList(x.methods, at);
      const own = methods.find(m => m.name === "close" || m.name === "handle" || (!m.static && LEASE_MEMBERS.has(m.name)));
      if (own !== undefined) throw new IrError(`${at}: "${own.name}" is the Lease's own`);
      if (x.cursor !== undefined && typeof x.cursor !== "boolean") throw new IrError(`${at}.cursor: a boolean`);
      const next = methods[0];
      if (x.cursor === true && (methods.length !== 1 || next!.name !== "next" || next!.static || !next!.async || next!.params.length !== 0 || next!.returns.kind !== "opt"))
        throw new IrError(`${at}: a cursor has one method, next(): async, an instance method without parameters, returning an optional`);
      return { kind, name: ident(x.name, at + ".name"), methods, releaseOnMain: methods.some(m => m.thread === "main"), requires: requires(x.requires, at + ".requires"), cursor: x.cursor === true,
        extends: x.extends === undefined ? undefined : ident(x.extends, at + ".extends"), native: native(x.native, at + ".native") };
    }
    if (kind === "function") return { kind, ...fn(x, at, []) };
    throw new IrError(`${at}.kind: struct, enum, class or function`);
  });
  const byName = new Map<string, Decl>();
  for (const d of decls) {
    if (reservedDeclaration(d.name)) throw new IrError(`ir: "${d.name}" is reserved in a generated module`);
    if (byName.has(d.name)) throw new IrError(`ir: "${d.name}" declared twice`);
    byName.set(d.name, d);
  }
  for (const d of decls) {
    if (d.kind !== "enum") continue;
    for (const m of d.methods) {
      const f = `${d.name}_${m.name}`;
      if (byName.has(f) || RESERVED.has(f)) throw new IrError(`ir: the function "${f}" of ${d.name}.${m.name} is taken`);
      if (!m.static && m.params.some(p => p.name === "self")) throw new IrError(`ir: ${d.name}.${m.name}: "self" is the enum value`);
    }
  }
  for (const d of decls) {
    const seen = new Set<string>([d.name]);
    for (let c: Decl = d; c.kind === "class" && c.extends !== undefined;) {
      const base = byName.get(c.extends);
      if (base?.kind !== "class") throw new IrError(`${c.name} extends: "${c.extends}" is not a class`);
      if (seen.has(base.name)) throw new IrError(`${c.name} extends: "${base.name}" is its own base class`);
      seen.add(base.name);
      c = base;
    }
  }
  const ir: Ir = { platform: text(o.platform, "ir.platform"), module: ident(o.module, "ir.module"), decls };
  for (const d of decls) for (const [t, at] of typesOf(d)) checkRefs(t, at, byName);
  for (const d of decls) if ((d.kind === "struct" || d.kind === "enum") && minWire(ir, d.name, []) === Infinity)
    throw new IrError(`ir: "${d.name}" contains itself without an optional or a container (no finite value)`);
  for (const d of decls) for (const [t, at] of typesOf(d)) checkSized(ir, t, at);
  return ir;
}

const BY_NAME = new WeakMap<Ir, ReadonlyMap<string, Decl>>();
/** The declaration `name` of a parsed document (checkRefs made sure every reference has one). */
export function declOf(ir: Ir, name: string): Decl {
  let m = BY_NAME.get(ir);
  if (m === undefined) BY_NAME.set(ir, m = new Map(ir.decls.map(d => [d.name, d])));
  return m.get(name)!;
}

/** Every type a declaration mentions directly, with where. */
export function typesOf(d: Decl): Array<[Type, string]> {
  const out: Array<[Type, string]> = [];
  const fnTypes = (f: Fn, at: string): void => {
    for (const p of f.params) out.push([p.type, `${at}(${p.name})`]);
    out.push([f.returns, `${at} result`]);
  };
  if (d.kind === "struct") for (const f of d.fields) out.push([f.type, `${d.name}.${f.name}`]);
  else if (d.kind === "enum") {
    for (const c of d.cases) for (const f of c.fields) out.push([f.type, `${d.name}.${c.name}.${f.name}`]);
    for (const m of d.methods) fnTypes(m, `${d.name}.${m.name}`);
  } else if (d.kind === "class") {
    if (d.extends !== undefined) out.push([{ kind: "ref", name: d.extends }, `${d.name} extends`]); // a woven shim is a handle of its abstract class
    for (const m of d.methods) fnTypes(m, `${d.name}.${m.name}`);
  }
  else fnTypes(d, d.name);
  return out;
}

/** The types directly inside `t` (callback signatures included). */
export function children(t: Type): Type[] {
  if (t.kind === "opt" || t.kind === "array") return [t.of];
  if (t.kind === "map") return [t.key, t.value];
  if (t.kind === "callback") return [...t.params.map(p => p.type), t.returns];
  return [];
}

function checkRefs(t: Type, at: string, byName: ReadonlyMap<string, Decl>): void {
  if (t.kind === "ref") {
    const d = byName.get(t.name);
    if (d === undefined) throw new IrError(`${at}: unknown type "${t.name}"`);
    if (d.kind === "function") throw new IrError(`${at}: "${t.name}" is a function, not a type`);
  }
  for (const c of children(t)) checkRefs(c, at, byName);
}

/** An array / map element must occupy wire bytes: a zero-size element (an empty struct) leaves a count unbounded. */
function checkSized(ir: Ir, t: Type, at: string): void {
  if (t.kind === "array" && minWireOf(ir, t.of) === 0) throw new IrError(`${at}: an array of zero-size elements`);
  for (const c of children(t)) checkSized(ir, c, at);
}

const SCALAR_BYTES: Readonly<Record<Scalar, number>> = { bool: 1, i8: 1, u8: 1, i16: 2, u16: 2, i32: 4, u32: 4, f32: 4, i64: 8, u64: 8, f64: 8 };

/**
 * The least wire bytes of a value of `t` (the bound `readArr` / `readMap` check a count against). A struct that contains
 * itself other than through an optional or a container has no finite value: Infinity, which an enum with another case passes over
 * and parseIr rejects.
 */
export function minWireOf(ir: Ir, t: Type, stack: readonly string[] = []): number {
  switch (t.kind) {
    case "scalar": return SCALAR_BYTES[t.scalar];
    case "string": case "bytes": case "array": case "map": return 8;
    case "attachment": return 4;
    case "opt": return 1;
    case "void": return 0;
    case "callback": return 8;
    case "ref": return minWire(ir, t.name, stack);
  }
}
function minWire(ir: Ir, name: string, stack: readonly string[]): number {
  const d = declOf(ir, name);
  if (d.kind === "class") return 5; // handle ref: u8 tag + u64 handle, or in a batch program u8 tag + u32 slot
  if (stack.includes(name)) return Infinity;
  const inner = [...stack, name];
  if (d.kind === "struct") return d.fields.reduce((n, f) => n + minWireOf(ir, f.type, inner), 0);
  if (d.kind === "enum") return 4 + Math.min(...d.cases.map(c => c.fields.reduce((n, f) => n + minWireOf(ir, f.type, inner), 0)));
  throw new IrError(`ir: "${name}" is not a type`);
}
