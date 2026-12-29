// `lith bindgen android` readers: the JVM class file format (JVMS §4: constant pool, access flags,
// fields, methods, the `Signature`, `ConstantValue`, `Exceptions` and `Runtime(In)Visible(Parameter)Annotations`
// attributes) and the zip container of `.jar` / `.aar` (stored and deflate entries, inflated by the host, #compress; an `.aar`'s `classes.jar`
// and `libs/*.jar` are read as nested jars). Pure: bytes in, plain data out; nothing here interprets the API (jvm-lower.ts).
import { crc32, inflateRaw } from "#compress";
import { compareLex } from "../../hir/ids.ts";

export class JvmFormatError extends Error {}

export const ACC = {
  PUBLIC: 0x0001, PRIVATE: 0x0002, PROTECTED: 0x0004, STATIC: 0x0008, FINAL: 0x0010, SYNCHRONIZED: 0x0020,
  BRIDGE: 0x0040, VARARGS: 0x0080, NATIVE: 0x0100, INTERFACE: 0x0200, ABSTRACT: 0x0400, SYNTHETIC: 0x1000,
  ANNOTATION: 0x2000, ENUM: 0x4000,
} as const;

/** An annotation element value (JVMS §4.7.16.1), decoded. */
export type ElementValue =
  | { readonly k: "const"; readonly tag: string; readonly value: number | bigint | string }
  | { readonly k: "enum"; readonly type: string; readonly name: string }
  | { readonly k: "class"; readonly desc: string }
  | { readonly k: "annotation"; readonly value: Annotation }
  | { readonly k: "array"; readonly values: readonly ElementValue[] };
export interface Annotation {
  /** The annotation type's field descriptor, e.g. `Landroidx/annotation/NonNull;`. */
  readonly type: string;
  readonly elements: ReadonlyMap<string, ElementValue>;
  /** RuntimeVisible (true) or RuntimeInvisible (false: CLASS retention, e.g. androidx.annotation.*). */
  readonly visible: boolean;
}
export interface Member {
  readonly access: number;
  readonly name: string;
  readonly desc: string;
  /** The generic `Signature` attribute, if any. */
  readonly signature: string | undefined;
  readonly annotations: readonly Annotation[];
  /** Methods: per declared parameter (as the attribute counts them), its annotations. */
  readonly paramAnnotations: ReadonlyArray<readonly Annotation[]>;
  /** Fields: the `ConstantValue`, if any. */
  readonly constant: number | bigint | string | undefined;
  /** Methods: the internal names of the declared `throws`. */
  readonly exceptions: readonly string[];
  /** Methods: the `MethodParameters` names (javac -parameters / kotlinc), per descriptor parameter; "" where unnamed. */
  readonly paramNames: readonly string[] | undefined;
}
export interface ClassFile {
  readonly major: number;
  readonly access: number;
  /** Internal name, e.g. `android/os/Vibrator`. */
  readonly name: string;
  readonly superName: string | undefined;
  readonly interfaces: readonly string[];
  readonly signature: string | undefined;
  readonly fields: readonly Member[];
  readonly methods: readonly Member[];
  readonly annotations: readonly Annotation[];
  /** `InnerClasses`: per inner class internal name, its outer class and declared access (the real one for nested types). */
  readonly inner: ReadonlyArray<{ readonly name: string; readonly outer: string | undefined; readonly simple: string | undefined; readonly access: number }>;
}

type Const =
  | { readonly t: "utf8"; readonly s: string } | { readonly t: "int"; readonly v: number } | { readonly t: "float"; readonly v: number }
  | { readonly t: "long"; readonly v: bigint } | { readonly t: "double"; readonly v: number } | { readonly t: "class"; readonly name: number }
  | { readonly t: "string"; readonly s: number } | { readonly t: "other" } | undefined;

class Bytes {
  pos = 0;
  readonly b: Uint8Array;
  readonly view: DataView;
  readonly what: string;
  constructor(b: Uint8Array, what: string) { this.b = b; this.view = new DataView(b.buffer, b.byteOffset, b.byteLength); this.what = what; }
  need(n: number): void { if (this.pos + n > this.b.length) throw new JvmFormatError(`${this.what}: truncated at byte ${this.pos}`); }
  u1(): number { this.need(1); return this.b[this.pos++]!; }
  u2(): number { this.need(2); const v = this.view.getUint16(this.pos); this.pos += 2; return v; }
  u4(): number { this.need(4); const v = this.view.getUint32(this.pos); this.pos += 4; return v; }
  i4(): number { this.need(4); const v = this.view.getInt32(this.pos); this.pos += 4; return v; }
  i8(): bigint { this.need(8); const v = this.view.getBigInt64(this.pos); this.pos += 8; return v; }
  f4(): number { this.need(4); const v = this.view.getFloat32(this.pos); this.pos += 4; return v; }
  f8(): number { this.need(8); const v = this.view.getFloat64(this.pos); this.pos += 8; return v; }
  take(n: number): Uint8Array { this.need(n); const s = this.b.subarray(this.pos, this.pos + n); this.pos += n; return s; }
}

/** JVM "modified UTF-8" (JVMS §4.4.7): `C0 80` for NUL, surrogates as two 3-byte sequences. Decoded to a JS string. */
export function modifiedUtf8(b: Uint8Array, what = "utf8"): string {
  let out = "";
  for (let i = 0; i < b.length;) {
    const x = b[i]!;
    if (x < 0x80 && x !== 0) { out += String.fromCharCode(x); i++; continue; }
    if ((x & 0xe0) === 0xc0 && i + 1 < b.length && (b[i + 1]! & 0xc0) === 0x80) {
      out += String.fromCharCode(((x & 0x1f) << 6) | (b[i + 1]! & 0x3f)); i += 2; continue;
    }
    if ((x & 0xf0) === 0xe0 && i + 2 < b.length && (b[i + 1]! & 0xc0) === 0x80 && (b[i + 2]! & 0xc0) === 0x80) {
      out += String.fromCharCode(((x & 0x0f) << 12) | ((b[i + 1]! & 0x3f) << 6) | (b[i + 2]! & 0x3f)); i += 3; continue;
    }
    throw new JvmFormatError(`${what}: malformed modified UTF-8 at byte ${i}`);
  }
  return out;
}

/** Parses one class file. */
export function parseClass(bytes: Uint8Array, what = "class"): ClassFile {
  const r = new Bytes(bytes, what);
  if (r.u4() !== 0xcafebabe) throw new JvmFormatError(`${what}: not a class file (bad magic)`);
  r.u2();
  const major = r.u2();
  const n = r.u2();
  const pool: Const[] = [undefined];
  for (let i = 1; i < n; i++) {
    const tag = r.u1();
    switch (tag) {
      case 1: pool.push({ t: "utf8", s: modifiedUtf8(r.take(r.u2()), `${what}: constant #${i}`) }); break;
      case 3: pool.push({ t: "int", v: r.i4() }); break;
      case 4: pool.push({ t: "float", v: r.f4() }); break;
      case 5: pool.push({ t: "long", v: r.i8() }, undefined); i++; break;
      case 6: pool.push({ t: "double", v: r.f8() }, undefined); i++; break;
      case 7: pool.push({ t: "class", name: r.u2() }); break;
      case 8: pool.push({ t: "string", s: r.u2() }); break;
      case 9: case 10: case 11: case 12: case 17: case 18: r.u4(); pool.push({ t: "other" }); break;
      case 15: r.u1(); r.u2(); pool.push({ t: "other" }); break;
      case 16: case 19: case 20: r.u2(); pool.push({ t: "other" }); break;
      default: throw new JvmFormatError(`${what}: unknown constant pool tag ${tag} at #${i}`);
    }
  }
  const utf8 = (i: number): string => {
    const c = pool[i];
    if (c?.t !== "utf8") throw new JvmFormatError(`${what}: constant #${i} is not a Utf8`);
    return c.s;
  };
  const cls = (i: number): string => {
    const c = pool[i];
    if (c?.t !== "class") throw new JvmFormatError(`${what}: constant #${i} is not a Class`);
    return utf8(c.name);
  };
  const constant = (i: number): number | bigint | string => {
    const c = pool[i];
    if (c?.t === "int" || c?.t === "float" || c?.t === "double" || c?.t === "long") return c.v;
    if (c?.t === "string") return utf8(c.s);
    if (c?.t === "utf8") return c.s;
    throw new JvmFormatError(`${what}: constant #${i} is not a loadable constant`);
  };
  const elementValue = (a: Bytes): ElementValue => {
    const tag = String.fromCharCode(a.u1());
    switch (tag) {
      case "B": case "C": case "D": case "F": case "I": case "J": case "S": case "Z": case "s": return { k: "const", tag, value: constant(a.u2()) };
      case "e": { const type = utf8(a.u2()); return { k: "enum", type, name: utf8(a.u2()) }; }
      case "c": return { k: "class", desc: utf8(a.u2()) };
      case "@": return { k: "annotation", value: annotation(a, true) };
      case "[": { const values: ElementValue[] = []; for (let m = a.u2(); m > 0; m--) values.push(elementValue(a)); return { k: "array", values }; }
      default: throw new JvmFormatError(`${what}: unknown annotation element tag "${tag}"`);
    }
  };
  const annotation = (a: Bytes, visible: boolean): Annotation => {
    const type = utf8(a.u2());
    const elements = new Map<string, ElementValue>();
    for (let m = a.u2(); m > 0; m--) { const k = utf8(a.u2()); elements.set(k, elementValue(a)); }
    return { type, elements, visible };
  };
  interface Attrs {
    signature?: string; constant?: number | bigint | string; exceptions: string[]; annotations: Annotation[];
    params: Annotation[][]; inner: ClassFile["inner"][number][]; names?: string[];
  }
  const attributes = (): Attrs => {
    const out: Attrs = { exceptions: [], annotations: [], params: [], inner: [] };
    for (let m = r.u2(); m > 0; m--) {
      const name = utf8(r.u2());
      const a = new Bytes(r.take(r.u4()), `${what}: ${name}`);
      if (name === "Signature") out.signature = utf8(a.u2());
      else if (name === "ConstantValue") out.constant = constant(a.u2());
      else if (name === "Exceptions") for (let k = a.u2(); k > 0; k--) out.exceptions.push(cls(a.u2()));
      else if (name === "RuntimeVisibleAnnotations" || name === "RuntimeInvisibleAnnotations")
        for (let k = a.u2(); k > 0; k--) out.annotations.push(annotation(a, name === "RuntimeVisibleAnnotations"));
      else if (name === "RuntimeVisibleParameterAnnotations" || name === "RuntimeInvisibleParameterAnnotations") {
        const count = a.u1();
        for (let p = 0; p < count; p++) {
          const list = (out.params[p] ??= []);
          for (let k = a.u2(); k > 0; k--) list.push(annotation(a, name === "RuntimeVisibleParameterAnnotations"));
        }
      } else if (name === "MethodParameters") {
        out.names = [];
        for (let k = a.u1(); k > 0; k--) { const n = a.u2(); a.u2(); out.names.push(n === 0 ? "" : utf8(n)); }
      } else if (name === "InnerClasses") {
        for (let k = a.u2(); k > 0; k--) {
          const inner = cls(a.u2()); const outer = a.u2(); const simple = a.u2(); const access = a.u2();
          out.inner.push({ name: inner, outer: outer === 0 ? undefined : cls(outer), simple: simple === 0 ? undefined : utf8(simple), access });
        }
      }
    }
    return out;
  };
  const access = r.u2();
  const name = cls(r.u2());
  const sup = r.u2();
  const interfaces: string[] = [];
  for (let k = r.u2(); k > 0; k--) interfaces.push(cls(r.u2()));
  const members = (): Member[] => {
    const out: Member[] = [];
    for (let k = r.u2(); k > 0; k--) {
      const acc = r.u2(); const mname = utf8(r.u2()); const desc = utf8(r.u2());
      const a = attributes();
      out.push({ access: acc, name: mname, desc, signature: a.signature, annotations: a.annotations, paramAnnotations: a.params,
        constant: a.constant, exceptions: a.exceptions, paramNames: a.names });
    }
    return out;
  };
  const fields = members();
  const methods = members();
  const a = attributes();
  if (r.pos !== bytes.length) throw new JvmFormatError(`${what}: ${bytes.length - r.pos} trailing bytes`);
  return { major, access, name, superName: sup === 0 ? undefined : cls(sup), interfaces, signature: a.signature, fields, methods,
    annotations: a.annotations, inner: a.inner };
}

// ---- descriptors and generic signatures (JVMS §4.3, §4.7.9.1) ----

type PrimCode = "Z" | "B" | "C" | "S" | "I" | "J" | "F" | "D" | "V";
/** A JVM type as a descriptor or a generic signature spells it. */
export type JType =
  | { readonly k: "prim"; readonly d: PrimCode }
  | { readonly k: "class"; readonly name: string; readonly args: readonly JArg[] }
  | { readonly k: "array"; readonly of: JType }
  | { readonly k: "tvar"; readonly name: string };
/** A type argument: `*`, `+T` (extends), `-T` (super) or exact. */
export type JArg = { readonly k: "any" } | { readonly k: "exact" | "extends" | "super"; readonly type: JType };
export interface JMethodType {
  readonly typeParams: readonly string[];
  readonly params: readonly JType[];
  readonly returns: JType;
}

class Sig {
  pos = 0;
  readonly s: string;
  constructor(s: string) { this.s = s; }
  fail(): never { throw new JvmFormatError(`bad signature "${this.s}" at ${this.pos}`); }
  peek(): string { return this.s[this.pos] ?? ""; }
  eat(c: string): void { if (this.s[this.pos] !== c) this.fail(); this.pos++; }
  ident(stop: string): string {
    const start = this.pos;
    while (this.pos < this.s.length && !stop.includes(this.s[this.pos]!)) this.pos++;
    if (this.pos === start) this.fail();
    return this.s.slice(start, this.pos);
  }
  type(): JType {
    const c = this.peek();
    if ("ZBCSIJFDV".includes(c) && c !== "") { this.pos++; return { k: "prim", d: c as PrimCode }; }
    if (c === "[") { this.pos++; return { k: "array", of: this.type() }; }
    if (c === "T") { this.pos++; const name = this.ident(";"); this.eat(";"); return { k: "tvar", name }; }
    if (c !== "L") this.fail();
    this.pos++;
    let name = this.ident("<;.");
    let args = this.args();
    while (this.peek() === ".") { // an inner class of a parameterized outer: Outer<T>.Inner
      this.pos++;
      name += "$" + this.ident("<;.");
      args = this.args();
    }
    this.eat(";");
    return { k: "class", name, args };
  }
  args(): JArg[] {
    if (this.peek() !== "<") return [];
    this.pos++;
    const out: JArg[] = [];
    while (this.peek() !== ">") {
      const c = this.peek();
      if (c === "*") { this.pos++; out.push({ k: "any" }); }
      else if (c === "+") { this.pos++; out.push({ k: "extends", type: this.type() }); }
      else if (c === "-") { this.pos++; out.push({ k: "super", type: this.type() }); }
      else out.push({ k: "exact", type: this.type() });
    }
    this.pos++;
    return out;
  }
  typeParams(): string[] {
    if (this.peek() !== "<") return [];
    this.pos++;
    const out: string[] = [];
    while (this.peek() !== ">") {
      out.push(this.ident(":"));
      this.eat(":");
      if (this.peek() !== "" && "L[T".includes(this.peek())) this.type(); // the class bound (may be absent)
      while (this.peek() === ":") { this.pos++; this.type(); } // interface bounds
    }
    this.pos++;
    return out;
  }
  end(): void { if (this.pos !== this.s.length) this.fail(); }
}

/** A field descriptor or field signature. */
export function parseFieldType(s: string): JType { const p = new Sig(s); const t = p.type(); p.end(); return t; }

/** A method descriptor or method signature (the `^` throws clause of a signature is ignored). */
export function parseMethodType(s: string): JMethodType {
  const p = new Sig(s);
  const typeParams = p.typeParams();
  p.eat("(");
  const params: JType[] = [];
  while (p.peek() !== ")") params.push(p.type());
  p.pos++;
  const returns = p.type();
  while (p.peek() === "^") { p.pos++; p.type(); }
  p.end();
  return { typeParams, params, returns };
}

/** The class signature's own type parameters (empty for a non-generic class). */
export function classTypeParams(signature: string | undefined): string[] {
  return signature === undefined ? [] : new Sig(signature).typeParams();
}

/** The erased descriptor spelling of a type (`Ljava/util/List;`, `[I`). */
export function descriptorOf(t: JType): string {
  switch (t.k) {
    case "prim": return t.d;
    case "class": return `L${t.name};`;
    case "array": return "[" + descriptorOf(t.of);
    case "tvar": return "Ljava/lang/Object;";
  }
}

// ---- zip (.jar / .aar) ----

export interface ZipEntry { readonly name: string; readonly data: Uint8Array }

/** The file entries of a zip archive (central directory order), each inflated. */
export function readZip(bytes: Uint8Array, what = "zip"): ZipEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new JvmFormatError(`${what}: not a zip archive (no end of central directory)`);
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const cdEnd = p + view.getUint32(eocd + 12, true);
  if (cdEnd > eocd) throw new JvmFormatError(`${what}: central directory runs past the end of the archive`);
  const out: ZipEntry[] = [];
  const dec = new TextDecoder("utf-8", { fatal: true });
  for (let i = 0; i < count; i++) {
    const bad = (): JvmFormatError => new JvmFormatError(`${what}: bad central directory entry ${i}`);
    if (p + 46 > cdEnd || view.getUint32(p, true) !== 0x02014b50) throw bad();
    const flags = view.getUint16(p + 8, true);
    const method = view.getUint16(p + 10, true);
    const csize = view.getUint32(p + 20, true);
    const usize = view.getUint32(p + 24, true);
    const nlen = view.getUint16(p + 28, true);
    const xlen = view.getUint16(p + 30, true);
    const clen = view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    if (p + 46 + nlen + xlen + clen > cdEnd) throw bad();
    const crc = view.getUint32(p + 16, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + xlen + clen;
    if (name.endsWith("/")) continue;
    if ((flags & 1) !== 0) throw new JvmFormatError(`${what}: ${name} is encrypted`);
    if (csize === 0xffffffff || usize === 0xffffffff || local === 0xffffffff) throw new JvmFormatError(`${what}: ${name}: zip64 is not supported`);
    if (local + 30 > bytes.length || view.getUint32(local, true) !== 0x04034b50) throw new JvmFormatError(`${what}: ${name}: bad local header`);
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    if (start + csize > bytes.length) throw new JvmFormatError(`${what}: ${name}: truncated`);
    const raw = bytes.subarray(start, start + csize);
    let data: Uint8Array;
    if (method === 0) data = raw;
    else if (method === 8) {
      try { data = inflateRaw(raw); } catch (e) {
        throw new JvmFormatError(`${what}: ${name}: inflate: ${e instanceof Error ? e.message : String(e)}`);
      }
    } else throw new JvmFormatError(`${what}: ${name}: compression method ${method} is not supported (stored / deflate)`);
    if (data.length !== usize) throw new JvmFormatError(`${what}: ${name}: size ${data.length}, the directory says ${usize}`);
    if (crc32(data) !== crc) throw new JvmFormatError(`${what}: ${name}: CRC mismatch`);
    out.push({ name, data });
  }
  return out;
}

/**
 * The class files of an input: a `.class`, a `.jar` or an `.aar` (its `classes.jar` and `libs/*.jar`), sorted by
 * internal name. `module-info` / `package-info` and multi-release `META-INF/versions/` copies are skipped.
 */
export function readClasses(bytes: Uint8Array, what: string): ClassFile[] {
  if (bytes.length >= 4 && new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0) === 0xcafebabe) return [parseClass(bytes, what)];
  const out: ClassFile[] = [];
  const visit = (entries: readonly ZipEntry[], at: string): void => {
    for (const e of entries) {
      if (e.name.endsWith(".jar") && (e.name === "classes.jar" || e.name.startsWith("libs/"))) visit(readZip(e.data, `${at}!${e.name}`), `${at}!${e.name}`);
      else if (e.name.endsWith(".class") && !e.name.startsWith("META-INF/") && !/(^|\/)(module|package)-info\.class$/.test(e.name))
        out.push(parseClass(e.data, `${at}!${e.name}`));
    }
  };
  visit(readZip(bytes, what), what);
  const seen = new Set<string>();
  for (const c of out) {
    if (seen.has(c.name)) throw new JvmFormatError(`${what}: class ${c.name} appears twice`);
    seen.add(c.name);
  }
  return out.sort((a, b) => compareLex(a.name, b.name));
}
