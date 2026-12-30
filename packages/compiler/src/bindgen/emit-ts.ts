// The TypeScript side of a `lith bindgen` projection: one `.gen.ts` module for a reachable closure.
// Every value crosses as Bincode-LE composed from the combinators of bincode-le.ts (one static expression per type; counts
// bounded by the element's least wire size); every call goes through the module's installed Transport (transport.ts).
// A method or function on the main thread ("thread": "main": @MainActor / @UiThread / STA) or completed later ("async")
// is projected as `Promise<T>` whatever its native result; a class is a Handle (a Lease, `await using`), a cursor
// class one that is also async-iterable.
// `<Module>Batch` records calls into one execBatch program (one native transition; handles produced earlier in the same
// batch are passed by slot). Output is deterministic: the same IR and roots give the same bytes.
import type { Closure } from "./closure.ts";
import { IrError, declOf, minWireOf, type Decl, type Fn, type Ir, type Param, type Scalar, type Type } from "./ir.ts";

export const RUNTIME_FILES = ["bincode-le.ts", "transport.ts", "binding.ts"] as const;

/** A copy of a runtime file for standalone output: binding.ts is the package's entry, and imports its neighbours by path there. */
export function vendoredRuntime(source: string): string { return source.replace(/"@typelith\/bindgen-runtime\/([a-z-]+)"/g, '"./$1.js"'); }

const CODEC: Readonly<Record<Scalar, string>> = { bool: "Bool", i8: "I8", i16: "I16", i32: "I32", i64: "I64", u8: "U8", u16: "U16",
  u32: "U32", u64: "U64", f32: "F32", f64: "F64" };

class Emitter {
  readonly ir: Ir;
  readonly shared: boolean;
  readonly classes: ReadonlyMap<string, Extract<Decl, { kind: "class" }>>;
  constructor(closure: Closure, shared: boolean) {
    this.ir = closure.ir;
    this.shared = shared;
    this.classes = new Map(closure.decls.flatMap(d => d.kind === "class" ? [[d.name, d] as const] : []));
  }

  derives(c: { readonly extends: string | undefined }, from: { readonly name: string }): boolean {
    const base = this.classes.get(c.extends ?? "");
    return base !== undefined && (base.name === from.name || this.derives(base, from));
  }

  decl(name: string): Decl { return declOf(this.ir, name); }
  isClass(t: Type): boolean { return t.kind === "ref" && this.decl(t.name).kind === "class"; }

  ts(t: Type): string {
    switch (t.kind) {
      case "scalar": return t.scalar === "bool" ? "boolean" : t.scalar === "i64" || t.scalar === "u64" ? "bigint" : "number";
      case "string": return "string";
      case "bytes": case "attachment": return "Uint8Array";
      case "void": return "void";
      case "opt": return `${this.ts(t.of)} | undefined`;
      case "array": return `ReadonlyArray<${this.ts(t.of)}>`;
      case "map": return `ReadonlyMap<${this.ts(t.key)}, ${this.ts(t.value)}>`;
      case "ref": return t.name;
      case "callback": {
        const r = this.ts(t.returns);
        return `((${t.params.map(p => `${p.name}: ${this.ts(p.type)}`).join(", ")}) => ${t.mode === "async" ? `${r} | Promise<${r}>` : r})`;
      }
    }
  }

  /** An expression of type `(w: Writer, v: ts(t)) => void`. */
  writer(t: Type): string {
    switch (t.kind) {
      case "scalar": return `$b.write${CODEC[t.scalar]}`;
      case "string": return "$b.writeStr";
      case "bytes": return "$b.writeBytes";
      case "attachment": return "$b.writeAttach";
      case "void": return "$writeVoid";
      case "opt": case "array": case "map": return `(($w: $b.Writer, $v: ${this.ts(t)}) => ${this.write(t, "$w", "$v")})`;
      case "ref": return this.isClass(t) ? "$writeHandle" : `$write_${t.name}`;
      case "callback": {
        const reads = t.params.map((p, i) => `const $a${i} = ${this.read(p.type)}; `).join("");
        const args = t.params.map((_, i) => `$a${i}`).join(", ");
        const answer = t.mode === "async"
          ? `return Promise.resolve($f(${args})).then(($x) => $ok(${this.writer(t.returns)}, $x), $fail);`
          : `return $ok(${this.writer(t.returns)}, $f(${args}));`;
        return `(($w: $b.Writer, $f: ${this.ts(t)}) => $b.writeLate($w, () => $transport().callback("${t.mode}", ($bytes, $att) => ` +
          `{ try { const $r = new $b.Reader($bytes, $att); ${reads}$r.end(); ${answer} } catch ($e) { return $fail($e); } })))`;
      }
    }
  }

  /** `t` written: the combinator applied directly (no wrapper function at the top level). */
  write(t: Type, w: string, v: string): string {
    if (t.kind === "opt") return `$b.writeOpt(${w}, ${v}, ${this.writer(t.of)})`;
    if (t.kind === "array") return `$b.writeArr(${w}, ${v}, ${this.writer(t.of)})`;
    if (t.kind === "map") return `$b.writeMap(${w}, ${v}, ${this.writer(t.key)}, ${this.writer(t.value)})`;
    if (t.kind === "ref" && this.isClass(t)) return `$writeHandle(${w}, ${v})`;
    return `${this.writer(t)}(${w}, ${v})`;
  }
  /** `t` read from `$r`, likewise. */
  read(t: Type): string {
    if (t.kind === "opt") return `$b.readOpt($r, ${this.reader(t.of)})`;
    if (t.kind === "array") return `$b.readArr($r, ${minWireOf(this.ir, t.of)}, ${this.reader(t.of)})`;
    if (t.kind === "map") return `$b.readMap($r, ${minWireOf(this.ir, t.key) + minWireOf(this.ir, t.value)}, ${this.reader(t.key)}, ${this.reader(t.value)})`;
    if (t.kind === "ref" && this.isClass(t)) return `new ${t.name}($readHandle($r))`;
    return `${this.reader(t)}($r)`;
  }

  /** An expression of type `(r: Reader) => ts(t)`. */
  reader(t: Type): string {
    switch (t.kind) {
      case "scalar": return `$b.read${CODEC[t.scalar]}`;
      case "string": return "$b.readStr";
      case "bytes": return "$b.readBytes";
      case "attachment": return "$b.readAttach";
      case "void": return "$readVoid";
      case "opt": case "array": case "map": return `(($r: $b.Reader): ${this.ts(t)} => ${this.read(t)})`;
      case "ref": return this.isClass(t) ? `(($r: $b.Reader): ${t.name} => ${this.read(t)})` : `$read_${t.name}`;
      case "callback": throw new IrError("bindgen: a callback is never read");
    }
  }

  fields(fields: readonly Param[]): string { return fields.map(f => `readonly ${f.name}: ${this.ts(f.type)}`).join("; "); }
  params(params: readonly Param[]): string { return params.map(p => `${p.name}: ${this.ts(p.type)}`).join(", "); }
  promised(f: Fn): boolean { return f.thread === "main" || f.async; }
  result(f: Fn): string { const r = this.ts(f.returns); return this.promised(f) ? `Promise<${r}>` : r; }

  /** The statements writing `self` (the statement, when an instance method) and the arguments to `$w`, then the call. */
  body(id: string, f: Fn, self: string | undefined): string[] {
    const out = ["    const $w = new $b.Writer();"];
    if (self !== undefined) out.push(`    ${self};`);
    for (const p of f.params) out.push(`    ${this.write(p.type, "$w", p.name)};`);
    out.push(this.promised(f)
      ? `    return $binding.callAsync("${id}", $w, ${this.reader(f.returns)}, ${f.thread === "main"});`
      : `    return $binding.call("${id}", $w, ${this.reader(f.returns)});`);
    return out;
  }

  typeDecl(d: Decl, out: string[]): void {
    if (d.kind === "struct") {
      out.push(`export interface ${d.name} { ${this.fields(d.fields)} }`);
      out.push(`function $write_${d.name}($w: $b.Writer, $v: ${d.name}): void {${d.fields.map(f => ` ${this.write(f.type, "$w", "$v." + f.name)};`).join("")} }`);
      out.push(`function $read_${d.name}($r: $b.Reader): ${d.name} {`);
      out.push(`  return { ${d.fields.map(f => `${f.name}: ${this.read(f.type)}`).join(", ")} };`);
      out.push("}");
    } else if (d.kind === "enum") {
      out.push(`export type ${d.name} =`);
      d.cases.forEach((c, i) => {
        const fields = c.fields.length === 0 ? "" : `; ${this.fields(c.fields)}`;
        out.push(`  | { readonly kind: "${c.name}"${fields} }${i === d.cases.length - 1 ? ";" : ""}`);
      });
      out.push(`function $write_${d.name}($w: $b.Writer, $v: ${d.name}): void {`);
      out.push("  switch ($v.kind) {");
      d.cases.forEach((c, i) => out.push(`    case "${c.name}": $b.writeTag($w, ${i});${c.fields.map(f => ` ${this.write(f.type, "$w", "$v." + f.name)};`).join("")} return;`));
      out.push("  }");
      out.push(`  throw new RangeError("bincode: invalid ${d.name} kind");`);
      out.push("}");
      out.push(`function $read_${d.name}($r: $b.Reader): ${d.name} {`);
      out.push("  const $tag = $b.readTag($r);");
      out.push("  switch ($tag) {");
      d.cases.forEach((c, i) => out.push(`    case ${i}: return { kind: "${c.name}"${c.fields.map(f => `, ${f.name}: ${this.read(f.type)}`).join("")} };`));
      out.push("  }");
      out.push(`  throw new RangeError("bincode: invalid ${d.name} tag " + $tag);`);
      out.push("}");
      // members of the value: `Enum_member(self, …)` (self is sent by value)
      for (const m of d.methods) {
        const ps = this.params(m.params);
        out.push(`export ${this.promised(m) ? "async " : ""}function ${d.name}_${m.name}(${m.static ? ps : ps === "" ? `self: ${d.name}` : `self: ${d.name}, ${ps}`}): ${this.result(m)} {`);
        out.push(...this.body(`${this.ir.module}:${d.name}.${m.name}`, m, m.static ? undefined : `$write_${d.name}($w, self)`).map(l => l.slice(2)));
        out.push("}");
      }
    }
  }

  classDecl(d: Extract<Decl, { kind: "class" }>, out: string[]): void {
    out.push(`export class ${d.name} extends ${d.extends ?? "$Handle"} {`);
    // A subclass may need the main thread for its release where the base does not: such a base takes the answer from it.
    const base = this.classes.get(d.extends ?? ""), asked = !d.releaseOnMain && [...this.classes.values()].some(c => c.releaseOnMain && this.derives(c, d));
    const release = asked ? "releaseOnMain" : String(d.releaseOnMain);
    out.push(`  constructor(handle: bigint${asked ? ", releaseOnMain = false" : ""}) { super(${base === undefined ? `$transport(), handle, ${release}` : asked || base.releaseOnMain !== d.releaseOnMain ? `handle, ${release}` : "handle"}); }`);
    for (const m of d.methods) {
      out.push(`  ${m.static ? "static " : ""}${this.promised(m) ? "async " : ""}${m.name}(${this.params(m.params)}): ${this.result(m)} {`);
      out.push(...this.body(`${this.ir.module}:${d.name}.${m.name}`, m, m.static ? undefined : "$writeHandle($w, this)"));
      out.push("  }");
    }
    if (d.cursor) {
      const t = this.ts((d.methods[0]!.returns as Extract<Type, { kind: "opt" }>).of);
      out.push("  /** `for await (const x of cursor)` pulls with next() (one at a time); leaving the loop early closes the cursor. */");
      out.push(`  [Symbol.asyncIterator](): AsyncIterator<${t}> {`);
      out.push("    return {");
      out.push(`      next: async (): Promise<IteratorResult<${t}>> => {`);
      out.push("        const value = await this.next();");
      out.push("        return value === undefined ? { done: true, value: undefined } : { done: false, value };");
      out.push("      },");
      out.push(`      return: async (): Promise<IteratorResult<${t}>> => {`);
      out.push("        await this.close();");
      out.push("        return { done: true, value: undefined };");
      out.push("      },");
      out.push("    };");
      out.push("  }");
    }
    out.push("}");
  }

  functionDecl(d: Extract<Decl, { kind: "function" }>, out: string[]): void {
    out.push(`export ${this.promised(d) ? "async " : ""}function ${d.name}(${this.params(d.params)}): ${this.result(d)} {`);
    out.push(...this.body(`${this.ir.module}:${d.name}`, d, undefined).map(l => l.slice(2)));
    out.push("}");
  }

  /** One execBatch operation per reachable method / function: `Class_method(self, …)` / `function(…)`. The JNI and WinRT
   *  dispatchers run a batch in one go, so an asynchronous member has no operation there; Swift and D-Bus await each one. */
  batch(decls: readonly Decl[], out: string[]): void {
    const name = `${this.ir.module[0]!.toUpperCase()}${this.ir.module.slice(1)}Batch`;
    const ops: Array<{ op: string; id: string; f: Fn; self: string | undefined }> = [];
    const waits = this.ir.platform !== "android" && this.ir.platform !== "windows";
    const add = (o: (typeof ops)[number]): void => { if (waits || !o.f.async) ops.push(o); };
    for (const d of decls) {
      if (d.kind === "class" || d.kind === "enum") for (const m of d.methods) add({ op: `${d.name}_${m.name}`, id: `${this.ir.module}:${d.name}.${m.name}`, f: m, self: m.static ? undefined : d.name });
      else if (d.kind === "function") add({ op: d.name, id: `${this.ir.module}:${d.name}`, f: d, self: undefined });
    }
    const taken = new Set(["run"]);
    for (const o of ops) {
      if (taken.has(o.op)) throw new IrError(`bindgen: the batch operation name "${o.op}" is taken (rename the function)`);
      taken.add(o.op);
    }
    out.push("/** Calls recorded into one execBatch program: one native transition (one main-thread hop if any call needs one). */");
    out.push(`export class ${name} extends $BindingBatch {`, `  constructor() { super($binding${this.shared ? "" : `, "${name}"`}); }`);
    for (const o of ops) {
      const ps = o.f.params.map(p => `${p.name}: ${this.isClass(p.type) ? `${this.ts(p.type)} | $BatchSlot<${this.ts(p.type)}>` : this.ts(p.type)}`);
      const selfType: Type | undefined = o.self === undefined ? undefined : { kind: "ref", name: o.self };
      if (selfType !== undefined) ps.unshift(this.isClass(selfType) ? `$self: ${o.self} | $BatchSlot<${o.self}>` : `$self: ${o.self}`);
      out.push(`  ${o.op}(${ps.join(", ")}): $BatchSlot<${this.ts(o.f.returns)}> {`);
      out.push(`    const $w = this.$op("${o.id}", ${o.f.thread === "main"});`);
      if (selfType !== undefined) out.push(this.isClass(selfType) ? "    this.$handle($self);" : `    ${this.write(selfType, "$w", "$self")};`);
      for (const p of o.f.params) out.push(this.isClass(p.type) ? `    this.$handle(${p.name});` : `    ${this.write(p.type, "$w", p.name)};`);
      out.push(`    return this.$slot(${this.reader(o.f.returns)});`);
      out.push("  }");
    }
    out.push("}");
  }
}

/** The `.gen.ts` source of a closure; `roots` are recorded in its header. */
export function emitCodec(closure: Closure): string {
  const out = ['// Generated from the D-Bus declaration IR.','import * as $b from "@typelith/bindgen-runtime/bincode-le";'];
  const e = new Emitter(closure, true);
  for (const d of closure.decls) e.typeDecl(d, out);
  out.push("export { $write_DBusValue, $read_DBusValue, $write_DBusEntry, $read_DBusEntry };");
  return out.join("\n") + "\n";
}

export function emitTs(closure: Closure, roots: readonly string[], shared = false, dbus = false, batch = true): string {
  const e = new Emitter(closure, shared);
  const runtime = shared ? "@typelith/bindgen-runtime" : "./runtime/binding.js";
  const out = [
    "// SPDX-License-Identifier: MIT",
    `// Generated by \`lith bindgen\`: ${closure.ir.platform} declarations of module ${closure.ir.module}, roots ${roots.join(", ")}.`,
    ...shared ? [] : ["// Do not edit: re-run lith bindgen. The runtime/ files beside it are the toolchain's."],
    `import * as $b from "${shared ? "@typelith/bindgen-runtime/bincode-le" : "./runtime/bincode-le.js"}";`,
    batch ? 'import { BindingModule as $BindingModule, BindingBatch as $BindingBatch, BatchSlot as $BatchSlot, Handle as $Handle,'
      : 'import { BindingModule as $BindingModule, Handle as $Handle,',
    `  PlatformError as $PlatformError, type Transport as $Transport, $ok, $fail, $writeVoid, $readVoid, $writeHandle, $readHandle } from "${runtime}";`,
    `export { ${batch ? "BatchSlot, " : ""}Handle, PlatformError, type CallbackMode, type PlatformErrorCode, type Reply, type Transport } from "${runtime}";`,
    `const $binding = new $BindingModule("${closure.ir.module}");`,
    'export function installTransport(transport: $Transport): void { $binding.install(transport); }',
    'function $transport(): $Transport { return $binding.transport(); }',
  ];
  const codec = shared && dbus && closure.decls.some(d => d.name === "DBusValue");
  if (codec) out.push('import { type DBusValue, type DBusEntry, $read_DBusValue, $write_DBusValue, $read_DBusEntry, $write_DBusEntry } from "@typelith/bindgen-dbus/codec";',
    'export type { DBusValue, DBusEntry } from "@typelith/bindgen-dbus/codec";');
  for (const d of closure.decls) {
    if (codec && (d.name === "DBusValue" || d.name === "DBusEntry")) continue;
    out.push("");
    if (d.kind === "struct" || d.kind === "enum") e.typeDecl(d, out);
    else if (d.kind === "class") e.classDecl(d, out);
    else e.functionDecl(d, out);
  }
  if (batch) { out.push(""); e.batch(closure.decls, out); }
  return out.join("\n") + "\n";
}
