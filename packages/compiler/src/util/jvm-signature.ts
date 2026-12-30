// JVM descriptors and generic signatures (JVMS §4.3, §4.7.9.1), for `lith bindgen android` and for the callbacks that an Android build weaves.

export class JvmFormatError extends Error {}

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

/** The woven subclass of `owner` (internal name): the single spelling shared with driver/packaging/mobile.ts. */
export function shimClassName(owner: string): string {
  return "Lith_" + owner.replaceAll("_", "_1").replaceAll("/", "_").replaceAll("$", "_2");
}
