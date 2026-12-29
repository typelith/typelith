// Value inflow family (release's closed-world analysis M2 / TFA and specialization): one module-level function receives values of different types through various "indirect channels":
// function values passed to libraries (map / sort / forEach / then / Array.from / replace callbacks), call / apply / bind, implicit runtime calls
// (toJSON, toString, valueOf, Symbol.iterator, getters), exception values, generator yield, Promise results, optional calls.
// If the analysis misses a channel it specializes wrongly. Also reference counting + cycle collection stress: random object graphs (parent and child pointing at each other, self-referencing closures, Map / arrays containing themselves) built and dropped repeatedly.

export const flowinSnippets = {
  channels(G) {
    const { ri, pick } = G;
    const id = G.fresh("H");
    const decls = [`type ${id}V = number | string | null | ${id}O | number[];`, `class ${id}O { n: number; constructor(n: number) { this.n = n; } toString(): string { return "O" + ${id}(this); } }`,
      `function ${id}(v: ${id}V): string { return v === null ? "nul" : typeof v === "number" ? "n" + sh(v) : typeof v === "string" ? "s" + v.length : Array.isArray(v) ? "a" + v.length : "o" + v.n; }`];
    const vals = () => pick([G.edge(), G.strLit(), "null", `new ${id}O(${ri(9)})`, `[${ri(5)}, 2]`]);
    const lines = [`  const out: string[] = [];`, `  const h = ${id};`];
    const n = 4 + ri(7);
    let isAsync = false;
    for (let i = 0; i < n; i++) {
      switch (ri(18)) {
        case 0: lines.push(`  out.push([${vals()}, ${vals()}].map(h).join("|"));`); break;
        case 1: lines.push(`  out.push(h.call(null, ${vals()}), h.apply(null, [${vals()}]), h.bind(null, ${vals()})());`); break;
        case 2: lines.push(`  { const xs: ${id}V[] = [${vals()}, ${vals()}, ${vals()}]; xs.sort((a, b) => h(a).length - h(b).length || (h(a) < h(b) ? -1 : h(a) > h(b) ? 1 : 0)); out.push(xs.map(h).join(",")); }`); break;
        case 3: lines.push(`  new Map<string, ${id}V>([["a", ${vals()}], ["b", ${vals()}]]).forEach((v) => out.push(h(v)));`); break;
        case 4: lines.push(`  out.push(Array.from([${vals()}, ${vals()}], h).join("~"));`); break;
        case 5: lines.push(`  out.push("x1y2".replace(/\\d/g, (m) => h(m === "1" ? ${vals()} : Number(m))));`); break;
        case 6: lines.push(`  out.push(JSON.stringify({ a: { toJSON(): string { return h(${vals()}); } }, b: [${ri(4)}] }));`); break;
        case 7: lines.push(`  out.push(\`\${new ${id}O(${G.edge()})}\` + [new ${id}O(${ri(5)}), 1].join("/"));`); break;
        case 8: lines.push(`  out.push("" + { valueOf(): number { return h(${vals()}).length; } } + { toString(): string { return h(${vals()}); } });`); break;
        case 9: lines.push(`  { function* g(): Generator<${id}V, void, undefined> { yield ${vals()}; yield ${vals()}; } out.push([...g()].map(h).join("+")); for (const v of g()) out.push(h(v)); }`); break;
        case 10: lines.push(`  { const o = { get p(): ${id}V { return ${vals()}; } }; const { p } = o; out.push(h(p), h(o.p)); }`); break;
        case 11: lines.push(`  try { throw ${vals()}; } catch (e) { out.push(h(e as ${id}V)); }`); break;
        case 12: lines.push(`  { const f = ((): ((v: ${id}V) => string) | undefined => ${pick(["h", "undefined"])})(); out.push(f?.(${vals()}) ?? "nf"); }`); break;
        case 13: isAsync = true; lines.push(`  out.push(await Promise.resolve<${id}V>(${vals()}).then(h), await new Promise<${id}V>((res) => res(${vals()})).then(h));`); break;
        case 14: isAsync = true; lines.push(`  { const r = await Promise.all([Promise.resolve<${id}V>(${vals()}), ${vals()}]); out.push(r.map(h).join("&")); }`); break;
        case 15: lines.push(`  { const k: Record<string, (v: ${id}V) => string> = { f: h }; out.push(k["f"]!(${vals()})); }`); break;
        case 16: lines.push(`  { const ws: { f: (v: ${id}V) => string; v: ${id}V }[] = [{ f: h, v: ${vals()} }, { f: (v) => "L" + h(v), v: ${vals()} }]; for (const w of ws) out.push(w.f(w.v)); }`); break;
        default: lines.push(`  { const m = new Map<${id}V, number>([[${vals()}, 1]]); for (const k of m.keys()) out.push(h(k)); }`); break;
      }
    }
    lines.push(`  console.log(\`$NAME \${out.join(" ")}\`);`);
    return { decls, lines, async: isAsync };
  },
  /** Reference counting and cycle collection: random graphs built and dropped repeatedly, the survivors checked at the end. */
  graphs(G) {
    const { ri, pick } = G;
    const id = G.fresh("Gn");
    const decls = [`class ${id} { id: number; kids: ${id}[] = []; parent: ${id} | null = null; m: Map<number, ${id}> = new Map(); f: (() => number) | null = null; self: unknown = null;`,
      `  constructor(id: number) { this.id = id; }`, `  sum(depth: number): number { let s = this.id; if (depth > 0) for (const k of this.kids) s += k.sum(depth - 1); return s % 1000003; } }`];
    const N = pick([200, 1000, 5000, 20000]);
    const lines = [`  const keep: ${id}[] = [];`, `  let made = 0;`, `  let chk = 0;`, `  for (let r = 0; r < ${N}; r++) {`, `    const a = new ${id}(r); const b = new ${id}(r + 1); made += 2;`];
    const ops = [`a.kids.push(b); b.parent = a;`, `a.m.set(r, b); b.m.set(r, a);`, `a.f = () => a.id + b.id;`, `b.self = b;`, `a.kids.push(a);`, `b.f = () => (b.parent === null ? 0 : b.parent.id);`,
      `const arr: unknown[] = [a, b]; arr.push(arr); a.self = arr;`, `const c = new ${id}(-r); c.kids.push(a, b); a.parent = c; b.parent = c; c.self = [c];`];
    for (let k = 0; k < 2 + ri(4); k++) lines.push(`    { ${pick(ops)} }`);
    lines.push(`    if (r % ${pick([7, 13, 97, 1000])} === 0) keep.push(${pick(["a", "b"])});`,
      `    if (keep.length > ${pick([3, 10, 50])}) { const x = keep.shift()!; chk = (chk + x.sum(2) + (x.f === null ? 0 : x.f())) % 1000003; ${pick(["x.kids.length = 0;", "x.m.clear();", "x.parent = null;", ""])} }`,
      `  }`, `  for (const x of keep) chk = (chk + x.sum(3) + x.kids.length + x.m.size + (x.f === null ? -1 : x.f())) % 1000003;`,
      `  console.log(\`$NAME \${made} \${keep.length} \${chk}\`);`);
    return { decls, lines };
  },
};
