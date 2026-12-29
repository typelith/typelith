// Phase 1 of `lith::sab` wire generation: pure `Schema ──▶ ResolvedLayout IR` + SHA-256 version folding.
// Validates naming rules, 8-byte alignment, and TS/Rust constraints; pre-computes all offsets, strides, and target expressions.

import { SAB_MIRROR_DATA, SAB_SLOT_CONTROL } from "./sab-runtime.ts";
import {
  type SabChannelSchema, type SabChannelSectionSpec, type SabDirection, type SabElement,
  type SabEnumSchema, type SabFieldSpec, type SabMirrorSchema, type SabPagesSchema,
  type SabRowSchema, type SabScalar,
} from "./sab-schemas.ts";
import { foldSchemaVersion, formatHex32 } from "./version-hash.ts";

const BANNED = new Set(["cmd", "seg", "sab", "cfg", "rec", "mut", "attr", "str", "ver", "pkt"]);
const TS_RESERVED = new Set([
  "arguments", "await", "break", "case", "catch", "class", "const", "continue", "debugger", "default", "delete",
  "do", "else", "enum", "eval", "export", "extends", "false", "finally", "for", "function", "if", "implements",
  "import", "in", "instanceof", "interface", "let", "new", "null", "package", "private", "protected", "public",
  "return", "static", "super", "switch", "this", "throw", "true", "try", "typeof", "var", "void", "while", "with", "yield",
]);

export type SeqlockLoaderMethod = "loadU32" | "loadBool" | "loadF32" | "loadF64" | "loadHandle";
export type PacketFixedMethod = "fixedU8" | "fixedU32" | "fixedF64" | "fixedI64";

export interface ResolvedField {
  readonly schemaName: string; readonly screamingName: string; readonly scalar: SabScalar;
  readonly wordOffset: number; readonly wordWidth: number; readonly byteOffset: number;
  readonly tsName: string; readonly tsType: "number" | "boolean";
  readonly seqlockLoader: SeqlockLoaderMethod; readonly rowReadExpr: string;
  readonly rustName: string; readonly rustScalarVariant: string; readonly rustEncodeStmt: string;
}
export interface ResolvedRow {
  readonly name: string; readonly wordStride: number; readonly f64Stride: number; readonly byteStride: number;
  readonly hasWords: boolean; readonly hasF64: boolean; readonly hasF32: boolean; readonly hasHandle: boolean;
  readonly reprC: boolean; readonly allowNonSnakeCase: boolean; readonly derives: readonly string[];
  readonly fields: readonly ResolvedField[];
}
export interface ResolvedHeaderWord {
  readonly index: number; readonly schemaName: string; readonly tsName: string; readonly packetByteOffset: number;
}
export type ResolvedSectionBody =
  | { readonly kind: "fixed"; readonly element: SabElement; readonly tsViewType: string; readonly packetMethod: PacketFixedMethod; readonly rustElementVariant: string }
  | { readonly kind: "pool" }
  | { readonly kind: "rows"; readonly sectionClassName: string; readonly row: ResolvedRow; readonly rustRowType: string };
export interface ResolvedChannelSection {
  readonly index: number; readonly id: number; readonly schemaName: string; readonly screamingName: string;
  readonly tsName: string; readonly strideBytes: number; readonly tsReaderType: string;
  readonly tsWriterInputType: string; readonly tsSlotInputType: string; readonly body: ResolvedSectionBody;
}
export interface ResolvedChannel {
  readonly kind: "channel"; readonly name: string; readonly screamingName: string;
  readonly magicAscii: string; readonly magic: number; readonly magicHex: string;
  readonly major: number; readonly version: number; readonly versionHex: string;
  readonly direction: SabDirection; readonly control: boolean; readonly defaultBase: number; readonly headerBytes: number;
  readonly tsPath: string; readonly runtimeTsPath: string; readonly runtimeImportPath: string;
  readonly hasPool: boolean; readonly hasRowsWithHandles: boolean; readonly derives: readonly string[];
  readonly headerWords: readonly ResolvedHeaderWord[]; readonly sections: readonly ResolvedChannelSection[];
}
export interface ResolvedMirror {
  readonly kind: "mirror"; readonly name: string; readonly screamingName: string;
  readonly major: number; readonly version: number; readonly versionHex: string;
  readonly byteLength: number; readonly wordCount: number; readonly dataWordBase: number;
  readonly tsPath: string; readonly runtimeTsPath: string; readonly runtimeImportPath: string;
  readonly derives: readonly string[]; readonly fields: readonly ResolvedField[];
}
export interface ResolvedPagesTable {
  readonly schemaName: string; readonly pascalName: string; readonly tsRowInterface: string;
  readonly readMethodName: string; readonly row: ResolvedRow; readonly rustRowType: string;
}
export interface ResolvedPages {
  readonly kind: "pages"; readonly name: string; readonly screamingName: string;
  readonly major: number; readonly version: number; readonly versionHex: string;
  readonly pageRows: number; readonly controlBytes: number; readonly controlWords: number; readonly controlDataWordBase: number;
  readonly tsPath: string; readonly runtimeTsPath: string; readonly runtimeImportPath: string;
  readonly privateFields: boolean; readonly controlFields: readonly ResolvedField[]; readonly tables: readonly ResolvedPagesTable[];
}
export interface ResolvedEnumVariant {
  readonly name: string; readonly screamingName: string; readonly value: number; readonly tsFormattedValue: string;
}
export interface ResolvedEnum {
  readonly name: string; readonly kind: "enumeration" | "flags"; readonly tsPath: string;
  readonly tsSyntax: "const-enum" | "erasable"; readonly rustRepr: "u32" | "u8";
  readonly rustScreamingConsts: boolean; readonly derives: readonly string[]; readonly variants: readonly ResolvedEnumVariant[];
}

export function checkSabName(name: string): void {
  if (!name) throw new Error("lith::sab name cannot be empty");
  const words: string[] = [""];
  for (let i = 0; i < name.length; i++) {
    const c = name[i]!;
    if (c === "_") { words.push(""); continue; }
    if (c >= "A" && c <= "Z" && words[words.length - 1]!.length > 0) words.push("");
    words[words.length - 1] += c.toLowerCase();
  }
  for (const w of words) {
    if (w && BANNED.has(w)) throw new Error(`${name}: no abbreviation \`${w}\` in a lith::sab name`);
  }
}

export const scalarWords = (s: SabScalar): number => (s === "f64" || s === "handle" ? 2 : 1);
export const fieldsWords = (fs: readonly SabFieldSpec[]): number => fs.reduce((n, f) => n + scalarWords(f.scalar), 0);
export const elementStride = (e: SabElement): number => (e === "u8" ? 1 : e === "u32" ? 4 : 8);

function camel(s: string): string {
  let out = "", up = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === "_") up = true;
    else if (up) { out += c.toUpperCase(); up = false; }
    else out += c;
  }
  return out;
}
const pascal = (s: string): string => { const c = camel(s); return c[0]!.toUpperCase() + c.slice(1); };
function screaming(p: string): string {
  let out = "";
  for (let i = 0; i < p.length; i++) {
    const c = p[i]!;
    if (c >= "A" && c <= "Z" && i > 0) out += "_";
    out += c.toUpperCase();
  }
  return out;
}

const align8 = (n: number): number => Math.ceil(n / 8) * 8;
const elementView = (e: SabElement): string =>
  e === "u8" ? "Uint8Array" : e === "u32" ? "Uint32Array" : e === "f64" ? "Float64Array" : "Int32Array";
const elementPacketMethod = (e: SabElement): PacketFixedMethod =>
  e === "u8" ? "fixedU8" : e === "u32" ? "fixedU32" : e === "f64" ? "fixedF64" : "fixedI64";
const seqlockLoaderOf = (s: SabScalar): SeqlockLoaderMethod =>
  s === "u32" ? "loadU32" : s === "bool" ? "loadBool" : s === "f32" ? "loadF32" : s === "f64" ? "loadF64" : "loadHandle";
const scalarRustVariant = (s: SabScalar): string => s[0]!.toUpperCase() + s.slice(1);
export const rustScalarType = (s: SabScalar, sabCrate: string): string => (s === "handle" ? `${sabCrate}::Handle` : s);

export function rustFieldDecodeExpr(f: ResolvedField, sabCrate: string): string {
  const at = f.wordOffset, nx = at + 1;
  if (f.scalar === "u32") return `words[${at}]`;
  if (f.scalar === "bool") return `words[${at}] != 0`;
  if (f.scalar === "f32") return `f32::from_bits(words[${at}])`;
  if (f.scalar === "f64") return `f64::from_bits(u64::from(words[${at}]) | (u64::from(words[${nx}]) << 32))`;
  return `${sabCrate}::schema::Handle { slot: words[${at}], generation: words[${nx}] }`;
}

export function sabRuntimeTsPath(tsPath: string): string {
  const marker = "/src/", idx = tsPath.indexOf(marker);
  if (idx >= 0) return `${tsPath.slice(0, idx + marker.length)}sab-wire.gen.ts`;
  const slash = tsPath.lastIndexOf("/");
  return slash >= 0 ? `${tsPath.slice(0, slash + 1)}sab-wire.gen.ts` : "sab-wire.gen.ts";
}

export function sabRuntimeImportPath(tsPath: string): string {
  const marker = "/src/", idx = tsPath.indexOf(marker);
  const rel = idx >= 0 ? tsPath.slice(idx + marker.length) : tsPath;
  const depth = rel.split("/").length - 1;
  return `${depth === 0 ? "./" : "../".repeat(depth)}sab-wire.gen.js`;
}

function majorOf(m?: number): number {
  const v = m ?? 1;
  if (!Number.isInteger(v) || v < 0 || v > 65535) throw new Error("major is at most 65535");
  return v;
}
function controlOf(c: SabChannelSchema): boolean {
  const slot = c.direction === "TypeScriptToRustSlot";
  if (slot && c.control === false) throw new Error("a slot channel always has the control line");
  return c.control ?? slot;
}
export function magicWord(magic: string): number {
  if (magic.length !== 4 || [...magic].some((c) => c.charCodeAt(0) > 0x7f)) throw new Error("magic is four ASCII bytes");
  return (magic.charCodeAt(0) | (magic.charCodeAt(1) << 8) | (magic.charCodeAt(2) << 16) | (magic.charCodeAt(3) << 24)) >>> 0;
}

function checkFields(fs: readonly SabFieldSpec[]): void {
  if (!fs.length) throw new Error("expected a struct with named fields");
  for (const f of fs) {
    checkSabName(f.name);
    if (f.name === "length") throw new Error("a lith::sab row field cannot be called length (the TS row class has one)");
  }
}
function checkLocals(own: readonly string[], fs: readonly SabFieldSpec[]): void {
  const seen = new Set(own);
  for (const { name } of fs) {
    if (TS_RESERVED.has(name)) throw new Error(`${name}: a reserved word of TypeScript, give the field another name`);
    if (seen.has(name)) throw new Error(`the generated reader already has a local called ${name}: give the field another name`);
    seen.add(name);
  }
}

export function validateRow(row: SabRowSchema): void {
  checkSabName(row.name); checkFields(row.fields);
  let at = 0;
  for (const f of row.fields) {
    const w = scalarWords(f.scalar);
    if (w === 2 && (at & 1) === 1) throw new Error(`${row.name}.${f.name}: an f64 or handle field must start at an even word (8-byte aligned)`);
    at += w;
  }
  if ((at & 1) === 1) throw new Error(`${row.name}: a row is a whole number of 8-byte units: add a u32 \`reserved\` field`);
}
export function validateChannel(c: SabChannelSchema): void {
  checkSabName(c.name); magicWord(c.magic); majorOf(c.major);
  if (!c.ts) throw new Error("channel needs ts = \"<generated file>\"");
  const ctl = controlOf(c);
  if (!c.header.length && !c.sections.length) throw new Error("expected a struct with named fields");
  c.header.forEach(checkSabName);
  if (c.header.length > 4) throw new Error("a channel has at most four u32 header words");
  if (ctl && c.sections.length > 16) throw new Error("a channel with a control line has at most 16 sections");
  for (const s of c.sections) {
    checkSabName(s.name);
    if (s.body.kind === "rows") {
      if (c.direction === "TypeScriptToRust") throw new Error("a TypeScriptToRust channel has no rows sections yet (use TypeScriptToRustSlot)");
      validateRow(s.body.row);
    }
  }
}
export function validateMirror(m: SabMirrorSchema): void {
  checkSabName(m.name); majorOf(m.major);
  if (!m.ts) throw new Error("mirror needs ts = \"<generated file>\"");
  checkFields(m.fields); checkLocals(["w", "out", "attempt", "version"], m.fields);
}
export function validatePages(p: SabPagesSchema): void {
  checkSabName(p.name); majorOf(p.major);
  if (!p.ts) throw new Error("mirror needs ts = \"<generated file>\"");
  if (!Number.isInteger(p.pageRows) || p.pageRows <= 0) throw new Error("paged mirror pageRows must be a positive integer");
  p.control.forEach((f) => checkSabName(f.name));
  if (!p.tables.length) throw new Error("paged mirror requires at least one Vec<Row> table");
  for (const t of p.tables) {
    checkSabName(t.name); validateRow(t.row);
    checkLocals(["c", "base", "attempt", "version", "page", "slot", "row", "control"], [...t.row.fields, ...p.control]);
  }
}
export function validateEnum(e: SabEnumSchema): void {
  checkSabName(e.name);
  if (!e.ts) throw new Error("needs ts = \"<generated file>\"");
  if (!e.variants.length) throw new Error(`${e.name}: enumeration requires at least one variant`);
  const max = e.rustRepr === "u8" ? 0xff : 0xffffffff;
  for (const v of e.variants) {
    checkSabName(v.name);
    if (!Number.isInteger(v.value) || v.value < 0 || v.value > max) throw new Error(`${e.name}::${v.name}: give every variant an explicit integer value`);
    if (e.kind === "flags" && (v.value === 0 || (v.value & (v.value - 1)) !== 0)) throw new Error(`${e.name}::${v.name}: a flag is a single bit`);
  }
}

const fieldTokens = (fs: readonly SabFieldSpec[]): (string | number)[] => fs.flatMap((f) => [f.name, f.scalar]);
function sectionVersionTokens(sections: readonly SabChannelSectionSpec[]): (string | number)[] {
  return sections.flatMap((s, i): (string | number)[] => {
    if (s.body.kind === "fixed") return [i + 1, s.name, "fixed", s.body.element];
    if (s.body.kind === "pool") return [i + 1, s.name, "pool"];
    return [i + 1, s.name, "rows", s.body.row.fields.length, ...fieldTokens(s.body.row.fields)];
  });
}

export function channelVersion(c: SabChannelSchema): number {
  validateChannel(c);
  return foldSchemaVersion(majorOf(c.major), "sab:channel", [
    c.name, c.magic, controlOf(c) ? 1 : 0, c.header.length, ...c.header, c.sections.length, ...sectionVersionTokens(c.sections),
  ]);
}
export function mirrorVersion(m: SabMirrorSchema): number {
  validateMirror(m);
  return foldSchemaVersion(majorOf(m.major), "sab:mirror", [m.name, m.fields.length, ...fieldTokens(m.fields)]);
}
export function pagesVersion(p: SabPagesSchema): number {
  validatePages(p);
  const tableTokens = p.tables.flatMap((t) => [t.name, t.row.fields.length, ...fieldTokens(t.row.fields)]);
  return foldSchemaVersion(majorOf(p.major), "sab:pages", [
    p.name, p.pageRows, p.control.length, ...fieldTokens(p.control), p.tables.length, ...tableTokens,
  ]);
}

function resolveFieldList(fs: readonly SabFieldSpec[], rowWordStride: number): readonly ResolvedField[] {
  let wordOffset = 0;
  return fs.map((f) => {
    const wordWidth = scalarWords(f.scalar), at = wordOffset, rustName = f.rustName ?? f.name;
    wordOffset += wordWidth;
    const rowAt = `i * ${rowWordStride} + ${at}`;
    const rowReadExpr =
      f.scalar === "u32" ? `this.#words[${rowAt}]!`
      : f.scalar === "bool" ? `this.#words[${rowAt}] !== 0`
      : f.scalar === "f32" ? `this.#singles[${rowAt}]!`
      : f.scalar === "f64" ? `this.#numbers[i * ${rowWordStride / 2} + ${at / 2}]!`
      : `this.#words[${rowAt}]! + HANDLE_HIGH_MULT * this.#words[i * ${rowWordStride} + ${at + 1}]!`;
    const rustEncodeStmt =
      f.scalar === "u32" ? `out[${at}] = self.${rustName};`
      : f.scalar === "bool" ? `out[${at}] = u32::from(self.${rustName});`
      : f.scalar === "f32" ? `out[${at}] = self.${rustName}.to_bits();`
      : f.scalar === "f64" ? `{ let b = self.${rustName}.to_bits(); out[${at}] = b as u32; out[${at + 1}] = (b >> 32) as u32; }`
      : `out[${at}] = self.${rustName}.slot; out[${at + 1}] = self.${rustName}.generation;`;
    return {
      schemaName: f.name, screamingName: f.name.toUpperCase(), scalar: f.scalar,
      wordOffset: at, wordWidth, byteOffset: 4 * at, tsName: camel(f.name),
      tsType: f.scalar === "bool" ? "boolean" : "number", seqlockLoader: seqlockLoaderOf(f.scalar),
      rowReadExpr, rustName, rustScalarVariant: scalarRustVariant(f.scalar), rustEncodeStmt,
    };
  });
}

export function resolveRow(row: SabRowSchema): ResolvedRow {
  validateRow(row);
  const wordStride = fieldsWords(row.fields);
  return {
    name: row.name, wordStride, f64Stride: wordStride / 2, byteStride: 4 * wordStride,
    hasWords: row.fields.some((f) => f.scalar === "u32" || f.scalar === "bool" || f.scalar === "handle"),
    hasF64: row.fields.some((f) => f.scalar === "f64"),
    hasF32: row.fields.some((f) => f.scalar === "f32"),
    hasHandle: row.fields.some((f) => f.scalar === "handle"),
    reprC: Boolean(row.reprC), allowNonSnakeCase: Boolean(row.allowNonSnakeCase),
    derives: row.derives ?? [], fields: resolveFieldList(row.fields, wordStride),
  };
}

export function resolveChannel(c: SabChannelSchema): ResolvedChannel {
  const version = channelVersion(c), magic = magicWord(c.magic), control = controlOf(c);
  const sections: ResolvedChannelSection[] = c.sections.map((s, index) => {
    const tsName = camel(s.name), screamingName = screaming(s.name);
    if (s.body.kind === "fixed") {
      const tsViewType = elementView(s.body.element);
      return {
        index, id: index + 1, schemaName: s.name, screamingName, tsName,
        strideBytes: elementStride(s.body.element), tsReaderType: tsViewType,
        tsWriterInputType: tsViewType, tsSlotInputType: tsViewType,
        body: {
          kind: "fixed", element: s.body.element, tsViewType,
          packetMethod: elementPacketMethod(s.body.element), rustElementVariant: s.body.element.toUpperCase(),
        },
      };
    }
    if (s.body.kind === "pool") {
      return {
        index, id: index + 1, schemaName: s.name, screamingName, tsName, strideBytes: 0,
        tsReaderType: "BytePool", tsWriterInputType: "readonly Uint8Array[]", tsSlotInputType: "SabSlotPoolInput",
        body: { kind: "pool" },
      };
    }
    const row = resolveRow(s.body.row), sectionClassName = `${pascal(s.name)}Section`;
    return {
      index, id: index + 1, schemaName: s.name, screamingName, tsName,
      strideBytes: row.byteStride, tsReaderType: sectionClassName,
      tsWriterInputType: "never", tsSlotInputType: "readonly number[]",
      body: { kind: "rows", sectionClassName, row, rustRowType: s.body.rustRowPath ?? s.body.row.name },
    };
  });
  return {
    kind: "channel", name: c.name, screamingName: screaming(c.name),
    magicAscii: c.magic, magic, magicHex: formatHex32(magic),
    major: majorOf(c.major), version, versionHex: formatHex32(version),
    direction: c.direction, control, defaultBase: control ? SAB_SLOT_CONTROL : 0,
    headerBytes: 32 + 16 * sections.length, tsPath: c.ts,
    runtimeTsPath: sabRuntimeTsPath(c.ts), runtimeImportPath: sabRuntimeImportPath(c.ts),
    hasPool: sections.some((s) => s.body.kind === "pool"),
    hasRowsWithHandles: sections.some((s) => s.body.kind === "rows" && s.body.row.hasHandle),
    derives: c.derives ?? [],
    headerWords: c.header.map((schemaName, index) => ({
      index, schemaName, tsName: camel(schemaName), packetByteOffset: 8 + 4 * index,
    })),
    sections,
  };
}

export function resolveMirror(m: SabMirrorSchema): ResolvedMirror {
  const version = mirrorVersion(m), dataWords = fieldsWords(m.fields);
  const byteLength = align8(SAB_MIRROR_DATA + 4 * dataWords);
  return {
    kind: "mirror", name: m.name, screamingName: screaming(m.name),
    major: majorOf(m.major), version, versionHex: formatHex32(version),
    byteLength, wordCount: byteLength / 4, dataWordBase: SAB_MIRROR_DATA / 4,
    tsPath: m.ts, runtimeTsPath: sabRuntimeTsPath(m.ts), runtimeImportPath: sabRuntimeImportPath(m.ts),
    derives: m.derives ?? [], fields: resolveFieldList(m.fields, dataWords),
  };
}

export function resolvePages(p: SabPagesSchema): ResolvedPages {
  const version = pagesVersion(p), controlDataWords = fieldsWords(p.control);
  const controlBytes = align8(SAB_MIRROR_DATA + 4 * controlDataWords);
  return {
    kind: "pages", name: p.name, screamingName: screaming(p.name),
    major: majorOf(p.major), version, versionHex: formatHex32(version),
    pageRows: p.pageRows, controlBytes, controlWords: controlBytes / 4, controlDataWordBase: SAB_MIRROR_DATA / 4,
    tsPath: p.ts, runtimeTsPath: sabRuntimeTsPath(p.ts), runtimeImportPath: sabRuntimeImportPath(p.ts),
    privateFields: Boolean(p.privateFields), controlFields: resolveFieldList(p.control, controlDataWords),
    tables: p.tables.map((t) => {
      const pascalName = pascal(t.name);
      return {
        schemaName: t.name, pascalName, tsRowInterface: `${p.name}${pascalName}`,
        readMethodName: `read${pascalName}`, row: resolveRow(t.row), rustRowType: t.rustRowPath ?? t.row.name,
      };
    }),
  };
}

export function resolveEnum(e: SabEnumSchema): ResolvedEnum {
  validateEnum(e);
  return {
    name: e.name, kind: e.kind, tsPath: e.ts, tsSyntax: e.tsSyntax, rustRepr: e.rustRepr,
    rustScreamingConsts: Boolean(e.rustScreamingConsts), derives: e.derives ?? [],
    variants: e.variants.map((v) => ({
      name: v.name, screamingName: screaming(v.name), value: v.value,
      tsFormattedValue: e.kind === "flags" ? `0x${v.value.toString(16)}` : `${v.value}`,
    })),
  };
}
