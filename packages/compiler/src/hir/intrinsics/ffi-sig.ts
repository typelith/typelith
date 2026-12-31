// The static C signature of lith:ffi calls. packages/std/macros/ffi.ts computes it from the
// compile-time definition table of `dlopen` / `FfiCallback` and writes it as the literal first argument of the `ffi.call` /
// `ffi.callback` primitives; emit/runtime/m5-ffi.ts decodes it to write the `call ccc` prototype and the callback trampoline. This module is
// the only implementation of the encoding, both ways.
//
// The text looks like `int32(pointer,int32)`. A variadic function has `;` after its fixed arguments:
// `int32(pointer,uint64,pointer;int32,double)` (fixedArgs = 3). Only types that matter to the ABI are recorded: pointer / buffer /
// arraybuffer / string and callback parameters are all `pointer`.

export const FFI_ARG_TYPES = [
  "bool", "char", "int8", "uint8", "int16", "uint16", "int32", "uint32", "int64", "uint64", "float", "double", "pointer",
] as const;
export type FfiCType = (typeof FFI_ARG_TYPES)[number];
export type FfiRetType = FfiCType | "void";

export interface FfiStruct {
  readonly fields: readonly FfiValue[];
  /** Only within a struct. A short vector is one ABI member, irrespective of lane count. */
  readonly vector?: boolean;
}

export function scalarSize(t: FfiCType): number {
  switch (t) {
    case "bool": case "char": case "int8": case "uint8": return 1;
    case "int16": case "uint16": return 2;
    case "int32": case "uint32": case "float": return 4;
    default: return 8;
  }
}

export function validVector(fields: readonly FfiValue[]): boolean {
  const lane = fields[0];
  if (typeof lane !== "string" || lane === "pointer" || lane === "bool" || lane === "char") return false;
  const size = fields.length * scalarSize(lane);
  return (size === 8 || size === 16) && fields.every((f) => f === lane);
}
export type FfiValue = FfiCType | FfiStruct;

export interface FfiSig<T extends FfiValue = FfiValue> {
  readonly ret: T | "void";
  readonly args: readonly T[];
  /** Number of fixed arguments; args.length for a function that is not variadic. */
  readonly fixedArgs: number;
}

const ARG_SET: ReadonlySet<string> = new Set(FFI_ARG_TYPES);

export function isFfiCType(name: string): name is FfiCType {
  return ARG_SET.has(name);
}

// Braces delimit records, colons separate fields. Commas and semicolons remain top-level only.
function encodeType(t: FfiValue | "void", field = false): string {
  if (typeof t === "string") return t;
  if (!t.fields.length) throw new Error("ffi signature: empty struct");
  const body = t.fields.map((f) => encodeType(f, true)).join(":");
  if (!t.vector) return "{" + body + "}";
  if (!field || !validVector(t.fields)) throw new Error("ffi signature: invalid vector");
  return "<" + body + ">";
}

function decodeType(s: string, role: string): FfiValue {
  let i = 0;
  const bad = (): Error => new Error("ffi signature: bad " + role + " type " + s);
  const read = (field: boolean): FfiValue => {
    const vector = field && s[i] === "<";
    if (s[i] === "{" || vector) {
      const fields: FfiValue[] = [];
      do {
        i++;
        fields.push(read(true));
      } while (s[i] === ":");
      if (s[i++] !== (vector ? ">" : "}")) throw bad();
      if (vector) {
        if (!validVector(fields)) throw bad();
        return { fields, vector: true };
      }
      return { fields };
    }
    const start = i;
    while (i < s.length && s[i] !== ":" && s[i] !== "}" && s[i] !== ">") i++;
    const name = s.slice(start, i);
    if (!isFfiCType(name)) throw bad();
    return name;
  };
  const value = read(false);
  if (i !== s.length) throw bad();
  return value;
}

export function encodeFfiSig(sig: FfiSig): string {
  if (!Number.isInteger(sig.fixedArgs) || sig.fixedArgs < 0 || sig.fixedArgs > sig.args.length) throw new Error(`ffi signature: fixedArgs ${sig.fixedArgs} out of range`);
  const fixed = sig.args.slice(0, sig.fixedArgs).map((t) => encodeType(t)).join(",");
  const rest = sig.args.slice(sig.fixedArgs).map((t) => encodeType(t)).join(",");
  return `${encodeType(sig.ret)}(${sig.fixedArgs === sig.args.length ? fixed : `${fixed};${rest}`})`;
}

export function decodeFfiSig(text: string): FfiSig {
  const open = text.indexOf("(");
  if (open < 0 || !text.endsWith(")")) throw new Error(`ffi signature: malformed ${text}`);
  const name = text.slice(0, open);
  const ret = name === "void" ? "void" : decodeType(name, "return");
  const inner = text.slice(open + 1, -1);
  const split = inner.indexOf(";");
  const list = (s: string): FfiValue[] => s === "" ? [] : s.split(",").map((t) => decodeType(t, "argument"));
  const fixed = list(split < 0 ? inner : inner.slice(0, split));
  const rest = split < 0 ? [] : list(inner.slice(split + 1));
  return { ret, args: [...fixed, ...rest], fixedArgs: fixed.length };
}
