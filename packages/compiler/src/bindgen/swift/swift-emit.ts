// The native side of a `lith bindgen swift` projection: one `<Module>.gen.swift` per closure, the
// hidden `@_cdecl` C ABI the Apple Transport calls, paired with the `.gen.ts` emit-ts.ts writes from the same closure.
// It reads only the IR (types, method ids, thread / async) and the `native` facts swift-lower.ts recorded (Swift
// spellings, labels, member kinds, throws, availability); the Bincode-LE cursor, the handle table (objects, struct boxes,
// AsyncSequence iterators as pull cursors) and the callback registry are runtime/LithBindgen.swift (shipped verbatim).
//
// C ABI of a module M (all entries reply through `reply(ctx, bytes, len, attachmentBases, attachmentLengths, count)` with
// the reply envelope of transport.ts — u8 0 + result, or u8 1 + str code + str message):
//   lith_bindgen_M_install(invoke, drop)                                   the callback entry points of the TS side
//   lith_bindgen_M_call(method, request, len, bases, lengths, n, reply, ctx)        Transport.call (replies before returning)
//   lith_bindgen_M_call_async(method, request, len, bases, lengths, n, main, reply, ctx)   Transport.callAsync
//   lith_bindgen_M_batch(program, len, bases, lengths, n, main, reply, ctx)                Transport.execBatch
//   lith_bindgen_M_release(handle, main, reply, ctx)                                       Transport.release
// `main` runs the work on the main actor; asynchronous replies come from whatever thread finished the work.
import type { Closure } from "../closure.ts";
import { IrError, minWireOf, type Decl, type Fn, type Ir, type Method, type Native, type Param, type Type } from "../ir.ts";
import { builtinOf, BYTE_SEQUENCE } from "./swift-lower.ts";
import { parseSwiftType, printSwiftType, type SType } from "./swift-syntax.ts";

export const SWIFT_RUNTIME_FILE = "LithBindgen.swift";

function str(n: Native, key: string, at: string): string {
  const v = n[key];
  if (typeof v !== "string") throw new IrError(`${at}: native.${key} missing (not a swift-lowered declaration)`);
  return v;
}
const flag = (n: Native, key: string): boolean => n[key] === true;
const availAttr = (n: Native): string => (typeof n.available === "string" ? `@available(${n.available}, *)\n` : "");

interface Op { readonly id: string; readonly fn: Fn; readonly owner: Extract<Decl, { kind: "class" | "enum" }> | undefined; readonly helper: string; readonly available: string | undefined }

class SwiftEmitter {
  readonly ir: Ir;
  readonly module: string;
  readonly out: string[] = [];
  readonly wanted = new Set<string>(); // "e:<decl>" / "d:<decl>": codecs to emit
  readonly emitted = new Set<string>();
  constructor(ir: Ir) { this.ir = ir; this.module = ir.module; }

  decl(name: string): Decl { return this.ir.decls.find(d => d.name === name)!; }
  swiftOf(d: Decl): string { return str(d.native, "swift", d.name); }

  /** A statement writing the Swift value `v` (Swift type `sw`, wire type `t`) to the writer `w`. */
  enc(t: Type, sw: SType, w: string, v: string): string {
    switch (t.kind) {
      case "scalar": {
        const b = builtinOf(sw);
        if (b === undefined) throw new IrError(`bindgen swift: ${printSwiftType(sw)} is not a scalar`);
        const x = b.toWire(v);
        if (t.scalar === "bool") return `${w}.bool(${x})`;
        if (t.scalar === "f32") return `${w}.f32(${x})`;
        if (t.scalar === "f64") return `${w}.f64(${x})`;
        return `${w}.fixed(${x})`;
      }
      case "string": return `${w}.str(${builtinOf(sw)?.toWire(v) ?? v})`;
      case "bytes": return `${w}.bytesInline(${sw.k === "named" && sw.name === BYTE_SEQUENCE ? `Array(${v})` : v})`;
      case "attachment": return `${w}.attach(${v})`;
      case "void": return "";
      case "opt": {
        if (sw.k !== "opt") throw new IrError(`bindgen swift: ${printSwiftType(sw)} is not optional`);
        return `try ${w}.opt(${v}) { w, x in ${this.enc(t.of, sw.of, "w", "x")} }`;
      }
      case "array": {
        const of = sw.k === "array" ? sw.of : sw.k === "named" && sw.args.length === 1 ? sw.args[0]! : undefined;
        if (of === undefined) throw new IrError(`bindgen swift: ${printSwiftType(sw)} is not a collection`);
        return `try ${w}.arr(${v}) { w, x in ${this.enc(t.of, of, "w", "x")} }`;
      }
      case "map": {
        if (sw.k !== "dict") throw new IrError(`bindgen swift: ${printSwiftType(sw)} is not a dictionary`);
        return `try ${w}.map(${v}, { w, k in ${this.enc(t.key, sw.key, "w", "k")} }, { w, x in ${this.enc(t.value, sw.value, "w", "x")} })`;
      }
      case "ref": {
        const d = this.decl(t.name);
        if (d.kind === "class") return `${w}.handle(LithHandles.put(${this.stored(d, v)}))`;
        this.wanted.add(`e:${d.name}`);
        return `try e_${d.name}(${w}, ${v})`;
      }
      case "callback": throw new IrError("bindgen swift: a callback is never written by the native side");
    }
  }

  /** An expression reading a Swift value of `sw` (wire type `t`) from the reader `r`; `slots` only for top-level handles. */
  dec(t: Type, sw: SType, r: string, slots: string): string {
    switch (t.kind) {
      case "scalar": {
        const b = builtinOf(sw);
        if (b === undefined) throw new IrError(`bindgen swift: ${printSwiftType(sw)} is not a scalar`);
        const raw = t.scalar === "bool" ? `try ${r}.bool()` : t.scalar === "f32" ? `try ${r}.f32()` : t.scalar === "f64" ? `try ${r}.f64()`
          : `try ${r}.fixed(${FIXED[t.scalar]}.self)`;
        return b.fromWire(raw);
      }
      case "string": return builtinOf(sw)?.fromWire(`try ${r}.str()`) ?? `try ${r}.str()`;
      case "bytes": return `try ${r}.bytesInline()`;
      case "attachment": return `try ${r}.attach()`;
      case "void": return "()";
      case "opt": {
        if (sw.k !== "opt") throw new IrError(`bindgen swift: ${printSwiftType(sw)} is not optional`);
        return `try ${r}.opt { r in ${this.dec(t.of, sw.of, "r", "nil")} }`;
      }
      case "array": {
        const set = sw.k === "named";
        const of = sw.k === "array" ? sw.of : sw.k === "named" && sw.args.length === 1 ? sw.args[0]! : undefined;
        if (of === undefined) throw new IrError(`bindgen swift: ${printSwiftType(sw)} is not a collection`);
        const arr = `try ${r}.arr(${minWireOf(this.ir, t.of)}) { r in ${this.dec(t.of, of, "r", "nil")} }`;
        return set ? `${printSwiftType(sw)}(${arr})` : arr;
      }
      case "map": {
        if (sw.k !== "dict") throw new IrError(`bindgen swift: ${printSwiftType(sw)} is not a dictionary`);
        return `try ${r}.map(${minWireOf(this.ir, t.key) + minWireOf(this.ir, t.value)}, { r in ${this.dec(t.key, sw.key, "r", "nil")} }, { r in ${this.dec(t.value, sw.value, "r", "nil")} })`;
      }
      case "ref": {
        const d = this.decl(t.name);
        if (d.kind === "class") {
          const shape = str(d.native, "shape", d.name);
          if (shape === "namespace") throw new IrError(`bindgen swift: ${d.name} has no values`);
          if (shape === "cursor") throw new IrError(`bindgen swift: ${this.swiftOf(d)} is a cursor (its handle holds the iterator), it cannot go back to Swift`);
          return shape === "box" ? `try LithHandles.box(${r}.handle(${slots}), as: ${this.swiftOf(d)}.self).value`
            : `try LithHandles.get(${r}.handle(${slots}), as: ${this.swiftOf(d)}.self)`;
        }
        if (d.kind === "struct" && !flag(d.native, "memberwise"))
          throw new IrError(`bindgen swift: ${this.swiftOf(d)} has no public memberwise init, so it cannot come from TypeScript (a parameter or a field of one)`);
        this.wanted.add(`d:${d.name}`);
        return `try d_${d.name}(${r})`;
      }
      case "callback": {
        if (sw.k !== "fn") throw new IrError(`bindgen swift: ${printSwiftType(sw)} is not a closure`);
        if (t.mode === "capture-before-return") {
          const type = "(" + sw.params.map(printSwiftType).join(", ") + ") -> Swift.Void";
          const args = sw.params.length === 1 ? "url" : "url, _";
          return `{ (cb: LithCallback) -> ${type} in return { ${args} in cb.capture(url) } }(LithCallback(try ${r}.fixed(UInt64.self), Lith_${this.module}.invoke, Lith_${this.module}.drop))`;
        }
        const xs = t.params.map((_, i) => `x${i}`);
        const sig = t.params.map((_, i) => `${xs[i]}: ${printSwiftType(sw.params[i]!)}`).join(", ");
        const body = t.params.map((p, i) => this.enc(p.type, sw.params[i]!, "w", xs[i]!)).filter(s => s !== "").join("; ");
        const fnType = `(${sw.params.map(printSwiftType).join(", ")}) -> Swift.Void`;
        return `{ (cb: LithCallback) -> ${fnType} in return { (${sig}) in let w = LithWriter(); do { ${body === "" ? "" : body + "; "}} catch { LithBindgen.dropped(error); return }; ` +
          `cb.invoke(w, sync: ${t.mode === "native-sync"}) } }(LithCallback(try ${r}.fixed(UInt64.self), Lith_${this.module}.invoke, Lith_${this.module}.drop))`;
      }
    }
  }

  codecs(): void {
    // codecs can want further codecs: emit until none is new
    for (;;) {
      const next = [...this.wanted].filter(k => !this.emitted.has(k)).sort();
      if (next.length === 0) return;
      for (const k of next) {
        this.emitted.add(k);
        const d = this.decl(k.slice(2));
        if (k.startsWith("e:")) this.encoder(d); else this.decoder(d);
      }
    }
  }
  encoder(d: Decl): void {
    const sw = this.swiftOf(d);
    const o = this.out;
    o.push("", `${availAttr(d.native)}private func e_${d.name}(_ w: LithWriter, _ v: ${sw}) throws {`);
    if (d.kind === "struct") {
      for (const f of d.fields) o.push(`  ${this.enc(f.type, this.fieldSwift(f), "w", `v.${str(f.native, "label", f.name)}`)}`);
    } else if (d.kind === "enum") {
      o.push("  switch v {");
      d.cases.forEach((c, i) => {
        const binds = c.fields.map((_, j) => `let x${j}`).join(", ");
        o.push(`  case .${str(c.native, "swift", c.name)}${c.fields.length === 0 ? "" : `(${binds})`}:`);
        o.push(`    w.tag(${i})`);
        c.fields.forEach((f, j) => { const s = this.enc(f.type, this.fieldSwift(f), "w", `x${j}`); if (s !== "") o.push(`    ${s}`); });
      });
      o.push(`  @unknown default: throw LithPlatformError(code: "INTERNAL", message: "an unknown case of ${sw}")`, "  }");
    }
    o.push("}");
  }
  decoder(d: Decl): void {
    const sw = this.swiftOf(d);
    const o = this.out;
    o.push("", `${availAttr(d.native)}private func d_${d.name}(_ r: LithReader) throws -> ${sw} {`);
    if (d.kind === "struct") {
      o.push(`  return ${sw}(${d.fields.map(f => `${str(f.native, "label", f.name)}: ${this.dec(f.type, this.fieldSwift(f), "r", "nil")}`).join(", ")})`);
    } else if (d.kind === "enum") {
      o.push("  let tag = try r.tag()", "  switch tag {");
      d.cases.forEach((c, i) => {
        const args = c.fields.map(f => { const l = str(f.native, "label", f.name); return `${l === "_" ? "" : l + ": "}${this.dec(f.type, this.fieldSwift(f), "r", "nil")}`; });
        const value = `.${str(c.native, "swift", c.name)}${c.fields.length === 0 ? "" : `(${args.join(", ")})`}`;
        if (typeof c.native.available === "string")
          o.push(`  case ${i}: if #available(${c.native.available}, *) { return ${value} } else { throw LithBindgen.unsupported("${sw}.${str(c.native, "swift", c.name)}", "${c.native.available}") }`);
        else o.push(`  case ${i}: return ${value}`);
      });
      o.push(`  default: throw LithBincodeError("invalid ${d.name} tag \\(tag)")`, "  }");
    }
    o.push("}");
  }
  fieldSwift(f: Param): SType { return parseSwiftType(str(f.native, "swift", f.name)); }

  /** What the handle table holds for the Swift value `v` of the class `d`: the object, a struct's box, a cursor's iterator. */
  stored(d: Decl, v: string): string {
    const shape = str(d.native, "shape", d.name);
    if (shape === "namespace") throw new IrError(`bindgen swift: ${d.name} has no values`);
    return shape === "box" ? `LithBox(${v})` : shape === "cursor" ? `LithCursor(${v}.makeAsyncIterator())` : v;
  }

  /** One helper per method / function: reads its arguments, calls, writes its result; the handle it made, if any. */
  helper(op: Op): void {
    const { fn, owner } = op;
    const at = op.id;
    const n = fn.native;
    const member = str(n, "member", at);
    const o = this.out;
    const isAsync = fn.async;
    const main = fn.thread === "main";
    o.push("", `${op.available === undefined ? "" : `@available(${op.available}, *)\n`}${main ? "@MainActor " : ""}private func ${op.helper}(_ r: LithReader, _ w: LithWriter, _ slots: [UInt64?]?) ${isAsync ? "async " : ""}throws -> UInt64? {`);
    const isStatic = owner === undefined || (fn as Method).static;
    let target: string;
    if (owner === undefined) target = this.module;
    else {
      const sw = this.swiftOf(owner);
      const shape = str(owner.native, "shape", owner.name);
      if (isStatic) target = sw;
      else if (owner.kind === "enum") { this.wanted.add(`d:${owner.name}`); o.push(`  let this = try d_${owner.name}(r)`); target = "this"; }
      else if (shape === "box") { o.push(`  let this = try LithHandles.box(r.handle(slots), as: ${sw}.self)`); target = "this.value"; }
      else if (shape === "cursor") { o.push(`  let this = try LithHandles.get(r.handle(slots), as: LithCursor<${sw}.AsyncIterator>.self)`); target = "this"; }
      else { o.push(`  let this = try LithHandles.get(r.handle(slots), as: ${sw}.self)`); target = "this"; }
    }
    fn.params.forEach((p, i) => {
      const top = p.type.kind === "ref" && this.decl(p.type.name).kind === "class" ? "slots" : "nil";
      const decoded = this.dec(p.type, parseSwiftType(str(p.native, "swift", `${at}(${p.name})`)), "r", top);
      if (typeof p.native.answer === "string") {
        const f = parseSwiftType(p.native.answer);
        if (f.k !== "fn") throw new IrError(at + ": expected native-sync closure");
        const args = f.params.map(() => "_").join(", ");
        o.push(`  let answer${i} = ${decoded}`, `  let a${i}: (${f.params.map(printSwiftType).join(", ")}) -> ${printSwiftType(f.result)} = { ${args ? args + " in " : ""}answer${i} }`);
      } else o.push(`  let a${i} = ${decoded}`);
    });
    const passed = fn.params.map((p, i) => { const l = str(p.native, "label", `${at}(${p.name})`); return l === "_" ? `a${i}` : `${l}: a${i}`; });
    const errorOut = typeof n.errorOut === "string" ? n.errorOut : undefined;
    if (errorOut !== undefined) {
      o.push("  var error: Foundation.NSError?");
      passed.push(errorOut === "_" ? "&error" : `${errorOut}: &error`);
    }
    const args = passed.join(", ");
    const effects = `${flag(n, "throws") ? "try " : ""}${flag(n, "await") ? "await " : ""}`;
    const name = str(n, "swift", at);
    // the objects are in hand: a release issued after this call need not wait for it to finish
    if (isAsync) o.push("  w.settle()");
    const call = member === "init" ? `${effects}${target}(${args})`
      : member === "get" ? `${effects}${target}.${name}`
      : member === "set" ? `${target}.${name} = a0`
      : `${effects}${target}.${name}(${args})`;
    const ret = fn.returns;
    const thrown = errorOut === undefined ? [] : ["  if let error = error { throw error }"];
    if (ret.kind === "void" || member === "set") { o.push(`  ${call}`, ...thrown, "  return nil", "}"); return; }
    o.push(`  let result = ${call}`, ...thrown);
    const rsw = parseSwiftType(str(n, "returns", at));
    if (ret.kind === "ref" && this.decl(ret.name).kind === "class") {
      if (str(this.decl(ret.name).native, "shape", ret.name) === "object") o.push("  try LithHandles.present(result)");
      o.push(`  let h = LithHandles.put(${this.stored(this.decl(ret.name), "result")})`, "  w.handle(h)", "  return h", "}");
      return;
    }
    o.push(`  ${this.enc(ret, rsw, "w", "result")}`, "  return nil", "}");
  }
}

const FIXED: Readonly<Record<string, string>> = { i8: "Int8", i16: "Int16", i32: "Int32", i64: "Int64", u8: "UInt8", u16: "UInt16", u32: "UInt32", u64: "UInt64" };

/** The `.gen.swift` source of a closure of a swift-lowered IR. */
export function emitSwift(closure: Closure, roots: readonly string[]): string {
  const e = new SwiftEmitter(closure.ir);
  const m = closure.ir.module;
  const ops: Op[] = [];
  let k = 0;
  for (const d of closure.decls) {
    if (d.kind === "class" || d.kind === "enum") for (const fn of d.methods) ops.push({ id: `${m}:${d.name}.${fn.name}`, fn, owner: d, helper: `m${k++}_${d.name}_${fn.name}`, available: avail(fn.native, d.native) });
    else if (d.kind === "function") ops.push({ id: `${m}:${d.name}`, fn: d, owner: undefined, helper: `m${k++}_${d.name}`, available: avail(d.native, {}) });
  }
  // the classes of `--implement`, as written
  for (const d of closure.decls) if (typeof d.native.source === "string") e.out.push("", `${availAttr(d.native)}${d.native.source}`);
  for (const op of ops) e.helper(op);
  e.codecs();
  const body = e.out;
  const promised = (f: Fn): boolean => f.thread === "main" || f.async;
  const site = (op: Op, call: string): string => op.available === undefined ? `return ${call}`
    : `if #available(${op.available}, *) { return ${call} } else { throw LithBindgen.unsupported("${op.id}", "${op.available}") }`;
  const syncCases = ops.filter(op => !promised(op.fn)).map(op => `    case "${op.id}": ${site(op, `try ${op.helper}(r, w, slots)`)}`);
  const asyncCases = ops.map(op => `    case "${op.id}": ${site(op, `try ${promised(op.fn) ? "await " : ""}${op.helper}(r, w, slots)`)}`);
  const ab = "_ bases: UnsafePointer<UnsafeRawPointer?>?, _ lengths: UnsafePointer<Int>?, _ count: Int";
  const head = [
    "// SPDX-License-Identifier: MIT",
    `// Generated by \`lith bindgen swift\`: the native side of ${closure.ir.platform}.gen.ts, module ${m}, roots ${roots.join(", ")}.`,
    "// Do not edit: re-run lith bindgen. LithBindgen.swift beside it is the toolchain's runtime, copied verbatim.",
    ...["Foundation", m, ...(e.out.some(l => l.includes("CoreGraphics.")) ? ["CoreGraphics"] : [])].filter((x, i, xs) => xs.indexOf(x) === i).sort().map(x => `import ${x}`),
    "",
    `private enum Lith_${m} {`,
    "  static var invoke: LithInvokeFn?",
    "  static var drop: LithDropFn?",
    "}",
    "",
    `@_cdecl("lith_bindgen_${m}_install")`,
    `public func lith_bindgen_${m}_install(_ invoke: LithInvokeFn, _ drop: LithDropFn) {`,
    `  Lith_${m}.invoke = invoke`,
    `  Lith_${m}.drop = drop`,
    "}",
    "",
    `private func lith_${m}_sync(_ method: String, _ r: LithReader, _ w: LithWriter, _ slots: [UInt64?]?) throws -> UInt64? {`,
    "  switch method {",
    ...syncCases,
    `    default: throw LithPlatformError(code: "INTERNAL", message: "${m}: no synchronous method " + method)`,
    "  }",
    "}",
    "",
    `private func lith_${m}_any(_ method: String, _ r: LithReader, _ w: LithWriter, _ slots: [UInt64?]?) async throws -> UInt64? {`,
    "  switch method {",
    ...asyncCases,
    `    default: throw LithPlatformError(code: "INTERNAL", message: "${m}: no method " + method)`,
    "  }",
    "}",
    "",
    `@_cdecl("lith_bindgen_${m}_call")`,
    `public func lith_bindgen_${m}_call(_ method: UnsafePointer<CChar>, _ request: UnsafePointer<UInt8>?, _ length: Int, ${ab}, _ reply: LithReplyFn, _ ctx: UnsafeMutableRawPointer?) {`,
    "  let r = LithReader(request, length, bases, lengths, count)",
    "  let m = String(cString: method)",
    `  LithBindgen.reply(reply, ctx) { w in _ = try lith_${m}_sync(m, r, w, nil); try r.end() }`,
    "}",
    "",
    `@_cdecl("lith_bindgen_${m}_call_async")`,
    `public func lith_bindgen_${m}_call_async(_ method: UnsafePointer<CChar>, _ request: UnsafePointer<UInt8>?, _ length: Int, ${ab}, _ main: Bool, _ reply: LithReplyFn, _ ctx: UnsafeMutableRawPointer?) {`,
    "  let r = LithReader(request, length, bases, lengths, count)",
    "  let m = String(cString: method)",
    `  LithBindgen.run(main, reply, ctx) { w in _ = try await lith_${m}_any(m, r, w, nil); try r.end() }`,
    "}",
    "",
    `@_cdecl("lith_bindgen_${m}_batch")`,
    `public func lith_bindgen_${m}_batch(_ program: UnsafePointer<UInt8>?, _ length: Int, ${ab}, _ main: Bool, _ reply: LithReplyFn, _ ctx: UnsafeMutableRawPointer?) {`,
    "  let r = LithReader(program, length, bases, lengths, count)",
    "  LithBindgen.run(main, reply, ctx) { w in",
    "    // later operations look their handles up as the program goes: it holds releases until it ends",
    "    let end = w.settle",
    "    w.settle = {}",
    "    defer { end() }",
    "    var slots: [UInt64?] = []",
    `    while try r.u8() == 1 { let m = try r.str(); slots.append(try await lith_${m}_any(m, r, w, slots)) }`,
    "    try r.end()",
    "  }",
    "}",
    "",
    `@_cdecl("lith_bindgen_${m}_release")`,
    `public func lith_bindgen_${m}_release(_ handle: UInt64, _ main: Bool, _ reply: LithReplyFn, _ ctx: UnsafeMutableRawPointer?) {`,
    "  LithBindgen.release(main, reply, ctx, handle)",
    "}",
  ];
  return [...head, ...body].join("\n") + "\n";
}

/** The member's own availability, else its type's. */
function avail(n: Native, owner: Native): string | undefined {
  return typeof n.available === "string" ? n.available : typeof owner.available === "string" ? owner.available : undefined;
}
