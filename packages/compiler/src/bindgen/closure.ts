// The whitelist reachable closure. A project names its roots (classes, functions, types); only they and what
// their signatures reach are projected, never a whole SDK. Unknown roots are an error (a typo must not project nothing).
import { children, IrError, typesOf, type Decl, type Ir, type Requires, type Type } from "./ir.ts";

export interface Closure {
  readonly ir: Ir;
  /** The reachable declarations, in the IR's own order (so the output does not depend on the order of the roots), but a base class
   *  before the classes that extend it. A class is released on the main thread when it or a base class asks for that. */
  readonly decls: readonly Decl[];
  /** The native requirements of every reachable declaration: per key, the union, sorted. */
  readonly requires: Requires;
}

export function reachable(ir: Ir, roots: readonly string[]): Closure {
  if (roots.length === 0) throw new IrError("bindgen: no roots (name the classes / functions / types to project)");
  const byName = new Map(ir.decls.map(d => [d.name, d] as const));
  const seen = new Set<string>();
  const work: string[] = [];
  for (const r of roots) {
    if (!byName.has(r)) throw new IrError(`bindgen: root "${r}" is not declared in ${ir.module}`);
    work.push(r);
  }
  const visit = (t: Type): void => {
    if (t.kind === "ref") work.push(t.name);
    for (const c of children(t)) visit(c);
  };
  while (work.length > 0) {
    const name = work.pop()!;
    if (seen.has(name)) continue;
    seen.add(name);
    for (const [t] of typesOf(byName.get(name)!)) visit(t);
  }
  const placed = new Map<string, Decl>();
  const place = (d: Decl): Decl => {
    const done = placed.get(d.name);
    if (done !== undefined) return done;
    const base = d.kind === "class" && d.extends !== undefined ? place(byName.get(d.extends)!) : undefined; // parseIr refuses cycles
    const out = d.kind === "class" && base?.kind === "class" && base.releaseOnMain ? { ...d, releaseOnMain: true } : d;
    placed.set(d.name, out);
    return out;
  };
  for (const d of ir.decls) if (seen.has(d.name)) place(d);
  const decls = [...placed.values()];
  const merged = new Map<string, Set<string>>();
  const add = (r: Requires): void => {
    for (const k of Object.keys(r)) {
      const xs = r[k]!;
      let set = merged.get(k);
      if (set === undefined) merged.set(k, set = new Set());
      for (const x of xs) set.add(x);
    }
  };
  for (const d of decls) {
    if (d.kind === "class") { add(d.requires); for (const m of d.methods) add(m.requires); }
    else if (d.kind === "enum") for (const m of d.methods) add(m.requires);
    else if (d.kind === "function") add(d.requires);
  }
  const requires: Record<string, readonly string[]> = {};
  for (const k of [...merged.keys()].sort()) requires[k] = [...merged.get(k)!].sort();
  return { ir, decls, requires };
}
