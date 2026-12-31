// The static C calls of lith:ffi (packages/std/src/lith/ffi.ts), expanded where they are written.
//
// The definitions table of `dlopen(path, definitions, options?)` must be a compile-time constant: its type (the `const Defs` type argument that
// the checker infers at the call, a readonly tuple of the literal with literal strings) is the signature table. It becomes
//   __ffiBind(path, definitions, options, ["f0", "f1", …], (lib, handle) => ({ f0: (...args) => …, … }))
// One closure per function: `__ffiArity`, then `__ffiArg*` per parameter (the TypeErrors of node:ffi; may replace a DataView / FfiCallback with a passable
// value), then the `ffi.call("<signature>", handle, k, args)` primitive (emit/runtime/m5-ffi.ts emits one `call ccc`); the result is typed by `__ffiResult*`.
// `callbackSlot(definition, fn)`, the default of the last parameter of `new FfiCallback`, becomes
//   ffi.callback("<signature>", (a0, …) => __ffiRet*(fn(a0, …)))
// `fromPointer(pointer, definition)` (a C function pointer, such as (*obj.vtable)[slot] of COM) becomes
//   ((p, d) => (__ffiFnPointer(p), (...args) => __ffiResult*(ffi.callPointer("<signature>", p, <checked args>))))(pointer, definition)
// The pointer is checked once (non-null bigint); each call is one `call ccc` through it.
// The text encoding of signatures is only in the compiler's hir/intrinsics/ffi-sig.ts.
//
// LITH-FFI-001: a definitions table (also that of fromPointer and FfiCallback) that is not a compile-time constant, an empty or recursive C struct,
// fixedArgs out of range, a `...` spread call. LITH-FFI-002: `dlopen<T>(path)` without a concrete type of a Node-API addon.
import {
  LIT_NUMBER, LIT_STRING, MEM_OPTIONAL, TK_CALL, TK_SPREAD, TUP_REQ, TY_ARRAY, TY_BIGINT, TY_BOOLEAN, TY_CLASS, TY_FUNC, TY_LIT, TY_NULL, TY_NUMBER,
  TY_OBJECT, TY_STRING, TY_TUPLE, TY_UNDEFINED, TY_UNION, TY_UNKNOWN, TY_VOID, defineMacro, makeDefKey, makeModuleKey,
  type ExprId as Node, type LocalTypeId as Ty, type TirMacroContext,
} from "@typelith/compiler/macro-sdk";
import { encodeFfiSig, validVector, type FfiCType, type FfiRetType, type FfiSig, type FfiStruct, type FfiValue } from "@typelith/compiler/ffi-sig";

const FFI_MODULE = makeModuleKey("lith", "ffi");
/** The primitives of the compiler (fe/shared/registry.ts). */
const PRIMITIVES_MODULE = makeModuleKey("std", "primitives.d.ts");

class NotStatic extends Error {}
class InvalidAddon extends NotStatic {}

/** node:ffi's scalar type names. */
const SCALARS: ReadonlySet<string> = new Set([
  "pointer", "buffer", "arraybuffer", "string", "bool", "char", "float", "double",
  "int8", "uint8", "int16", "uint16", "int32", "uint32", "int64", "uint64",
]);

/** A parameter of a definition: a scalar, a struct or a C function pointer. */
type Param = FfiStruct | { readonly scalar: string } | { readonly callback: CallbackDef };
interface FunctionDef { readonly args: readonly Param[]; readonly fixedArgs: number; readonly ret: string | FfiStruct }
interface CallbackDef { readonly args: readonly string[]; readonly ret: string }

/** The ABI type of a node:ffi type name. */
function cType(name: string): FfiCType {
  return name === "buffer" || name === "arraybuffer" || name === "string" ? "pointer" : name as FfiCType;
}

const isPointerClass = (name: string): boolean => cType(name) === "pointer";
const is64 = (name: string): boolean => name === "int64" || name === "uint64";

/** [lo, end) of an integer type of at most 32 bits (node:ffi's bool is uint8; char takes either range). */
function intRange(name: string): [number, number] | undefined {
  switch (name) {
    case "bool": case "uint8": return [0, 256];
    case "char": return [-128, 256];
    case "int8": return [-128, 128];
    case "uint16": return [0, 65536];
    case "int16": return [-32768, 32768];
    case "uint32": return [0, 4294967296];
    case "int32": return [-2147483648, 2147483648];
    default: return undefined;
  }
}

type Rewrite = "dlopen" | "pointer" | "slot";

function expand(ctx: TirMacroContext, what: Rewrite): void {
  const { reader, types, editor: e } = ctx, site = reader.at(ctx.site, TK_CALL);
  const args_ = reader.readCallArgs(site), typeArgs_ = reader.readCallTypeArgs(site);
  const raw = (id: Ty) => types.getType(types.unaliased(id));
  const entry = (id: Ty) => types.structureOf(id);
  const members = (id: Ty, what: string) => {
    const e = entry(id);
    if (e?.tag !== TY_OBJECT || e.stringIndex !== undefined || e.numberIndex !== undefined) {
      throw new NotStatic(`${what} is not a constant object (write the table as an object literal or \`as const\`)`);
    }
    return e.members;
  };
  const literal = (id: Ty, what: string): string => {
    const e = entry(id);
    if (e?.tag !== TY_LIT || e.lit.kind !== LIT_STRING) throw new NotStatic(`${what} is not a string literal type`);
    return e.lit.value;
  };
  const tuple = (id: Ty, what: string) => {
    const e = entry(id);
    if (e?.tag !== TY_TUPLE || e.elements.some((x) => x.kind !== TUP_REQ || x.variadic)) {
      throw new NotStatic(`${what} is not a constant tuple (write \`as const\`, or the table inline)`);
    }
    return e.elements.map((x) => x.type);
  };
  const member = (ms: ReturnType<typeof members>, name: string) => ms.find((m) => m.name === name && m.sym === 0);
  const scalar = (id: Ty, what: string): string => {
    const name = literal(id, what);
    if (!SCALARS.has(name)) throw new NotStatic(`${what}: unknown FFI type "${name}"`);
    return name;
  };
  const callbackSig = (id: Ty, what: string): CallbackDef => {
    const ms = members(id, what);
    const args = member(ms, "arguments");
    const ret = member(ms, "return");
    if (args === undefined || ret === undefined) throw new NotStatic(`${what} needs \`arguments\` and \`return\``);
    const r = literal(ret.type, `${what}.return`);
    if (r !== "void" && !SCALARS.has(r)) throw new NotStatic(`${what}.return: unknown FFI type "${r}"`);
    return { args: tuple(args.type, `${what}.arguments`).map((a, i) => scalar(a, `${what}.arguments[${i}]`)), ret: r };
  };
  const active = new Set<Ty>();
  const struct = (id: Ty, what: string): FfiStruct => {
    const field = member(members(id, what), "struct");
    if (!field || active.has(id)) throw new NotStatic(what + " must be a finite struct");
    const types = tuple(field.type, what + ".struct");
    if (!types.length) throw new NotStatic(what + " must have at least one field");
    active.add(id);
    try {
      return { fields: types.map((ty, i) => {
        const path = what + ".struct[" + i + "]";
        if (entry(ty)?.tag !== TY_OBJECT) return cType(scalar(ty, path));
        const ms = members(ty, path);
        const vector = member(ms, "vector");
        if (!vector) return struct(ty, path);
        const fields = tuple(vector.type, path + ".vector").map((lane) => cType(scalar(lane, path)));
        if (member(ms, "struct") || !validVector(fields)) {
          throw new NotStatic(path + " must be an 8 or 16 byte vector of identical numeric lanes");
        }
        return { vector: true, fields };
      }) };
    } finally {
      active.delete(id);
    }
  };
  const param = (id: Ty, what: string): Param => {
    const e = entry(id);
    if (e?.tag === TY_OBJECT) {
      const ms = e.members;
      if (member(ms, "struct") !== undefined) return struct(id, what);
      const cb = member(ms, "callback");
      if (cb === undefined) throw new NotStatic(`${what} is neither an FFI type name nor { callback }`);
      return { callback: callbackSig(cb.type, `${what}.callback`) };
    }
    return { scalar: scalar(id, what) };
  };
  const definition = (id: Ty, what: string): FunctionDef => {
    const ms = members(id, what);
    const args = member(ms, "arguments");
    const ret = member(ms, "return");
    if (args === undefined || ret === undefined) throw new NotStatic(`${what} needs \`arguments\` and \`return\``);
    const params = tuple(args.type, `${what}.arguments`).map((a, i) => param(a, `${what}.arguments[${i}]`));
    const r = entry(ret.type)?.tag === TY_OBJECT ? struct(ret.type, what + ".return") : literal(ret.type, what + ".return");
    if (typeof r === "string" && r !== "void" && !SCALARS.has(r)) throw new NotStatic(what + ".return: unknown FFI type " + r);
    let fixedArgs = params.length;
    const fixed = member(ms, "fixedArgs");
    if (fixed !== undefined) {
      const f = entry(fixed.type);
      const absent = (fixed.flags & MEM_OPTIONAL) !== 0 && (f?.tag === TY_UNDEFINED || f?.tag === TY_UNION);
      if (!absent) {
        if (f?.tag !== TY_LIT || f.lit.kind !== LIT_NUMBER) throw new NotStatic(`${what}.fixedArgs is not a number literal type`);
        const n = f.lit.value;
        if (!Number.isInteger(n) || n < 0 || n > params.length) {
          throw new NotStatic(`${what}.fixedArgs must be an integer in 0..${params.length} (got ${n})`);
        }
        fixedArgs = n;
      }
    }
    return { args: params, fixedArgs, ret: r };
  };
  const sigOf = (def: FunctionDef): FfiSig => ({
    ret: typeof def.ret !== "string" || def.ret === "void" ? def.ret : cType(def.ret),
    args: def.args.map((p) => ("callback" in p ? "pointer" : "fields" in p ? p : cType(p.scalar))),
    fixedArgs: def.fixedArgs,
  });

  // ---- building the rewrites ----
  const num = e.internPrimitiveType(TY_NUMBER), str = e.internPrimitiveType(TY_STRING), bool = e.internPrimitiveType(TY_BOOLEAN), unk = e.internPrimitiveType(TY_UNKNOWN);
  const big = e.internPrimitiveType(TY_BIGINT), voidT = e.internPrimitiveType(TY_VOID), undef = e.internPrimitiveType(TY_UNDEFINED);
  const unkArr = e.internArrayType(unk, false);
  const strArr = e.internArrayType(str, false);
  const n = (x: number) => e.litNum(num, x);
  const s = (x: string) => e.litStr(str, x);
  const helper = (name: string, args: Node[], result?: Ty, typeArgs: Ty[] = []) => e.callDef(makeDefKey(FFI_MODULE, name), args, typeArgs, result);
  /** `ffi.<name>(...)` of lith:internal:core (t5 binds it to the registry primitive by its DefKey). */
  const primitive = (name: string, args: Node[], result: Ty): Node => {
    const bind = e.importValue(makeDefKey(PRIMITIVES_MODULE, "ffi"));
    const nsTy = reader.getBind(bind).typeId;
    const fnTy = members(nsTy, "lith:internal:core ffi").find((m) => m.name === name)?.type;
    if (fnTy === undefined) throw new Error(`lith:ffi macros: lith:internal:core has no ffi.${name}`);
    return e.call(result, e.prop(fnTy, e.ident(nsTy, bind, e.internStr("ffi")), e.internStr(name)), args);
  };
  const jsType = (name: string): Ty => (name === "void" ? voidT : isPointerClass(name) || is64(name) ? big : num);
  const resultHelper = (name: string): string => (name === "void" ? "__ffiResultVoid" : jsType(name) === big ? "__ffiResultBigint" : "__ffiResultNumber");

  /** The checks of argument `i` (node:ffi's), wrapped around `args`. */
  const check = (args: Node, i: number, p: Param): Node => {
    if ("callback" in p) return helper("__ffiArgCallback", [args, n(i)]);
    if ("fields" in p) {
      const checker = e.internFuncType([{ params: [{ name: "fields", type: unkArr }], returnType: unkArr }]);
      const validate = e.closure(checker, ["fields"], (read) => {
        let fields = read(0);
        p.fields.forEach((f, j) => { fields = check(fields, j, typeof f === "string" ? { scalar: f } : f); });
        return fields;
      });
      return helper("__ffiArgStruct", [args, n(i), n(p.fields.length), validate]);
    }
    const name = p.scalar;
    if (isPointerClass(name)) return helper("__ffiArgPointer", [args, n(i)]);
    if (is64(name)) return helper("__ffiArgInt64", [args, n(i), e.litBool(bool, name === "int64")]);
    if (name === "float" || name === "double") return helper("__ffiArgFloat", [args, n(i), s(name)]);
    const [lo, end] = intRange(name)!;
    return helper("__ffiArgInt", [args, n(i), n(lo), n(end), s(name === "bool" ? "uint8" : name)]);
  };

  /** One function's closure `(...args) => __ffiResult*(<call>(checked args))`; `call` makes the primitive from the args. */
  const callClosure = (def: FunctionDef, call: (args: Node) => Node): Node => {
    const tupleType = (f: FfiValue): Ty => typeof f === "string" ? jsType(f)
      : e.internTupleType(f.fields.map((x) => ({ kind: TUP_REQ, type: tupleType(x) })), true);
    const ret = typeof def.ret === "string" ? jsType(def.ret) : tupleType(def.ret);
    const fnTy = e.internFuncType([{ params: [{ name: "args", type: unkArr, rest: true }], returnType: ret }]);
    return e.closure(fnTy, ["args"], (param) => {
      let args: Node = helper("__ffiArity", [param(0), n(def.args.length)]);
      def.args.forEach((p, i) => { args = check(args, i, p); });
      return typeof def.ret === "string" ? helper(resultHelper(def.ret), [call(args)], ret)
        : helper("__ffiResultStruct", [call(args)], ret, [ret]);
    });
  };

  // Intern before descending so recursive interfaces have finite graphs. Only local
  // graph indices cross the boundary (never TIR ids). Row zero describes module.exports.
  const rewriteAddon = (site: Node): void => {
    const root = reader.typeOf(site);
    const ids = new Map<Ty, number>();
    const rows: Node[] = [];
    const numbers = e.internArrayType(num, false);
    const row = (kind: string, refs: number[] = [], names: string[] = [], flags: number[] = []) => {
      const args: Node[] = [s(kind), e.arrayLit(numbers, refs.map(n)), e.arrayLit(strArr, names.map(s)), e.arrayLit(numbers, flags.map(n))];
      // Accessors are lexical TIR objects. The binding performs the read at
      // access time, after the shell has been interned (including cycles).
      if (kind === "object" && names.length) {
        const reader = e.internFuncType([{ params: [{ name: "index", type: num }], returnType: unk }]);
        const writer = e.internFuncType([{ params: [{ name: "index", type: num }, { name: "value", type: unk }], returnType: voidT }]);
        const factory = e.internFuncType([{ params: [{ name: "read", type: reader }, { name: "write", type: writer }], returnType: unk }]);
        args.push(e.closure(factory, ["read", "write"], param => e.object(unk, names.map((name, i) => ({
          name, get: e.call(unk, param(0), [n(i)]),
          set: (value: () => Node) => e.call(voidT, param(1), [n(i), value()]),
        })))));
      }
      return helper("__ffiShape", args);
    };
    const invalid = (where: string): never => {
      throw new InvalidAddon(`dlopen<T>(path) needs a concrete Node-API export type at ${where}`);
    };
    const visit = (ty: Ty, where: string): number => {
      const id = types.unaliased(ty);
      const old = ids.get(id);
      if (old !== undefined) return old;
      const index = rows.length;
      ids.set(id, index);
      rows.push(site); // its place, for a type that refers to itself
      const nominal = raw(id);
      if (nominal?.tag === TY_CLASS && index !== 0) {
        const key = types.canonicalDef(nominal.def);
        if (key === makeDefKey(makeModuleKey("std", "src/async/promise.ts"), "Promise") && nominal.typeArgs.length === 1) {
          rows[index] = row("promise", [visit(nominal.typeArgs[0]!, where + ".then")]);
          return index;
        }
        const name = key === makeDefKey(makeModuleKey("std", "src/values/errors.ts"), "Error") ? "Error"
          : key === makeDefKey(makeModuleKey("std", "src/binary/buffer.ts"), "Uint8Array") ? "Uint8Array" : undefined;
        if (name !== undefined) {
          rows[index] = row(name);
          return index;
        }
      }
      const x = entry(id);
      if (!x || (index === 0 && x.tag !== TY_OBJECT && x.tag !== TY_FUNC)) return invalid(where);
      switch (x.tag) {
        case TY_NUMBER: rows[index] = row("number"); break;
        case TY_STRING: rows[index] = row("string"); break;
        case TY_BIGINT: rows[index] = row("bigint"); break;
        case TY_BOOLEAN: rows[index] = row("boolean"); break;
        case TY_UNDEFINED: rows[index] = row("undefined"); break;
        case TY_NULL: rows[index] = row("null"); break;
        case TY_VOID: rows[index] = row("void"); break;
        case TY_ARRAY: rows[index] = row("array", [visit(x.elem, where + "[]")]); break;
        case TY_UNION: rows[index] = row("union", x.members.map(m => visit(m, where))); break;
        case TY_FUNC: case TY_OBJECT: {
          const fields = x.tag === TY_OBJECT ? x.members : [];
          const calls = x.tag === TY_OBJECT ? x.callSignatures : x.signatures;
          const ctors = x.tag === TY_OBJECT ? x.constructSignatures : [];
          if (x.tag === TY_OBJECT && (x.numberIndex || x.stringIndex || fields.some(m => m.sym !== 0))) return invalid(where);
          if (!fields.length && !calls.length && !ctors.length) return invalid(where);
          const names = fields.map(m => m.name);
          const flags = fields.map(m => m.flags & MEM_OPTIONAL);
          const refs = fields.map(m => visit(m.type, where + "." + m.name));
          for (const sig of [...calls, ...ctors]) {
            if (sig.typeParams.length) return invalid(where);
            const args = sig.params.map((p, i) => {
              const a = raw(p.type);
              return visit(p.rest && a?.tag === TY_ARRAY ? a.elem : p.type, where + ".arg" + i);
            });
            const ret = visit(sig.returnType, where + ".return");
            refs.push(rows.length);
            rows.push(row(ctors.includes(sig) ? "new" : "call", [ret, ...args], [], sig.params.map(p => p.rest ? 2 : p.optional ? 1 : 0)));
          }
          rows[index] = row(calls.length || ctors.length ? "function" : "object", refs, names, flags);
          break;
        }
        default: return invalid(where);
      }
      return index;
    };
    visit(root, "exports");
    const graph = e.arrayLit(e.internArrayType(reader.typeOf(rows[0]!), false), rows);
    const path = e.moveNode(args_[0]!);
    const system = makeModuleKey("lith", "internal:system");
    const load = makeDefKey(system, "napiLoad");
    // Only an archive providing the Node-API kernel can supply this binding (2A-R).
    const binding = (): Node => {
      if (!types.lookupDecl(load)) return helper("__ffiNoNapi", [path]);
      // The kernel retains the factory result per NapiEnv. Only std creates WeakMaps.
      const factory = e.importValue(makeDefKey(FFI_MODULE, "__ffiEnvironment"));
      const init = e.ident(reader.getBind(factory).typeId, factory, e.internStr("__ffiEnvironment"));
      return e.callDef(load, [path, init]);
    };
    e.withOrigin(site, () => e.replaceNode(site, helper("__ffiProject", [binding(), graph], root, [root])));
  };

  const rewriteDlopen = (site: Node): void => {
    const argc = args_.length;
    for (let i = 0; i < argc; i++) {
      if (reader.is(args_[i]!, TK_SPREAD)) throw new NotStatic("dlopen cannot be called with `...` arguments");
    }
    if (argc === 1) return rewriteAddon(site);
    if (argc < 2 || argc > 3) throw new NotStatic(`dlopen takes 1, 2 or 3 arguments (got ${argc})`);
    const defsTy = typeArgs_[0] !== undefined ? typeArgs_[0] : reader.typeOf(args_[1]!);
    const names: string[] = [];
    const defs: FunctionDef[] = [];
    for (const m of members(defsTy, "definitions")) {
      if (m.sym !== 0) throw new NotStatic("definitions keys must be names");
      names.push(m.name);
      defs.push(definition(m.type, `definitions.${m.name}`));
    }
    const siteTy = reader.typeOf(site);
    const fnsTy = members(siteTy, "dlopen's result").find((m) => m.name === "functions")?.type;
    if (fnsTy === undefined) throw new Error("lith:ffi macros: dlopen's result type has no functions");
    const libTy = members(siteTy, "dlopen's result").find((m) => m.name === "lib")!.type;
    const path = e.moveNode(args_[0]!);
    const table = e.moveNode(args_[1]!);
    const options = argc > 2 ? e.moveNode(args_[2]!) : e.litUndef(undef);
    const makeTy = e.internFuncType([{ params: [{ name: "lib", type: libTy }, { name: "handle", type: unk }], returnType: fnsTy }]);
    const make = e.closure(makeTy, ["lib", "handle"], (outer) => e.object(fnsTy, defs.map((def, k) => ({
      name: names[k]!,
      value: callClosure(def, (args) => primitive("call", [s(encodeFfiSig(sigOf(def))), outer(1), n(k), args], unk)),
    }))));
    const names_ = e.arrayLit(strArr, names.map(s));
    e.withOrigin(site, () => e.replaceNode(site, helper("__ffiBind", [path, table, options, names_, make], siteTy, [fnsTy])));
  };

  const rewriteSlot = (site: Node): void => {
    const [definition, fn] = args_;
    if (definition === undefined || fn === undefined) throw new NotStatic("new FfiCallback takes (definition, fn)");
    const defTy = typeArgs_[0] ?? reader.typeOf(definition);
    const cb = callbackSig(defTy, "FfiCallback definition");
    const sig: FfiSig = { ret: (cb.ret === "void" ? "void" : cType(cb.ret)) as FfiRetType, args: cb.args.map(cType), fixedArgs: cb.args.length };
    const fnTy = entry(reader.typeOf(fn));
    const fnSig = fnTy?.tag === TY_FUNC ? fnTy.signatures[0] : fnTy?.tag === TY_OBJECT ? fnTy.callSignatures[0] : undefined;
    if (fnSig === undefined) throw new NotStatic("the FfiCallback function is not a function value");
    const fnRet = fnSig.returnType;
    // A function declaring fewer parameters gets only those (the rest would be ignored: there is no `arguments`).
    const passed = fnSig.params.some((p) => p.rest) ? cb.args.length : Math.min(fnSig.params.length, cb.args.length);
    const ret = jsType(cb.ret);
    const wrapperTy = e.internFuncType([{ params: cb.args.map((a, i) => ({ name: `a${i}`, type: jsType(a) })), returnType: ret }]);
    const target = e.moveNode(fn) as Node;
    e.withOrigin(site, () => {
      const wrapper = e.closure(wrapperTy, cb.args.map((_, i) => `a${i}`), (a) => {
        const result = e.call(fnRet, target, cb.args.slice(0, passed).map((_, i) => a(i)));
        if (cb.ret === "void") return result;
        if (isPointerClass(cb.ret)) return helper("__ffiRetPointer", [result]);
        if (is64(cb.ret)) return helper("__ffiRetInt64", [result, e.litBool(bool, cb.ret === "int64")]);
        if (cb.ret === "float" || cb.ret === "double") return helper("__ffiRetFloat", [result, s(cb.ret)]);
        const [lo, end] = intRange(cb.ret)!;
        return helper("__ffiRetInt", [result, n(lo), n(end), s(cb.ret === "bool" ? "uint8" : cb.ret)]);
      });
      e.replaceNode(site, primitive("callback", [s(encodeFfiSig(sig)), wrapper], num));
    });
  };

  const rewritePointer = (site: Node): void => {
    const argc = args_.length;
    for (let i = 0; i < argc; i++) {
      if (reader.is(args_[i]!, TK_SPREAD)) throw new NotStatic("fromPointer cannot be called with `...` arguments");
    }
    if (argc !== 2) throw new NotStatic(`fromPointer takes (pointer, definition) (got ${argc} arguments)`);
    const defTy = typeArgs_[0] !== undefined ? typeArgs_[0] : reader.typeOf(args_[1]!);
    const def = definition(defTy, "fromPointer definition");
    const siteTy = reader.typeOf(site);
    const args = [args_[0]!, args_[1]!];
    e.withOrigin(site, () => e.replaceNode(site, e.withArguments(siteTy, args, read =>
      e.seq(siteTy, helper("__ffiFnPointer", [read(0)], big),
        callClosure(def, argv => primitive("callPointer", [s(encodeFfiSig(sigOf(def))), read(0), argv], unk))))));
  };

  try {
    if (what === "dlopen") rewriteDlopen(site);
    else if (what === "pointer") rewritePointer(site);
    else rewriteSlot(site);
  } catch (err) {
    if (!(err instanceof NotStatic)) throw err;
    ctx.reportError(site, err.message, err instanceof InvalidAddon ? "LITH-FFI-002" : "LITH-FFI-001");
  }
}

export const dlopen = defineMacro<(path: string, definitions?: unknown, options?: unknown) => unknown>(ctx => { expand(ctx, "dlopen"); });
export const fromPointer = defineMacro<(pointer: bigint, definition: unknown) => unknown>(ctx => { expand(ctx, "pointer"); });
/** The slot of an `FfiCallback`: a C function that calls `fn`. */
export const callbackSlot = defineMacro<(definition: unknown, fn: unknown) => number>(ctx => { expand(ctx, "slot"); });
