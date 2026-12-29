// Shape family: discriminated unions (switch narrowing, narrowing by field in, optional fields and delete), key order of object spread / Object.entries, representation conversion at function boundaries
// (number[] into (number | string)[] parameters, optional and rest parameters, returned unions), arrows capturing this in class methods and callbacks, recursion and mutual recursion.

export const shapeSnippets = {
  discrim(G) {
    const { ri, pick } = G;
    const id = G.fresh("U");
    const decls = [`type ${id} = { k: "c"; r: number } | { k: "s"; a: number; b?: string } | { k: "t"; p: [number, string]; q: number | null } | { k: "n"; next: ${id} | null; v: number };`];
    const mk = (d) => pick([`{ k: "c", r: ${G.edge()} }`, `{ k: "s", a: ${ri(9)} }`, `{ k: "s", a: ${ri(9)}, b: ${G.strLit()} }`, `{ k: "t", p: [${ri(9)}, ${G.strLit()}], q: ${pick(["null", "1.5", "-0"])} }`,
      d > 0 ? `{ k: "n", next: ${mk(d - 1)}, v: ${ri(9)} }` : `{ k: "n", next: null, v: 0 }`]);
    const lines = [`  const xs: ${id}[] = [${Array.from({ length: 3 + ri(4) }, () => mk(2)).join(", ")}];`, `  let log = "";`,
      `  function area(u: ${id}): number { switch (u.k) { case "c": return u.r * u.r; case "s": return u.a * (u.b === undefined ? 1 : u.b.length); case "t": return u.p[0] + (u.q ?? 100); case "n": return u.v + (u.next === null ? 0 : area(u.next)); } }`,
      `  function desc(u: ${id}): string { if ("r" in u) return "C" + sh(u.r); if ("p" in u) return "T" + u.p[1].length; if ("next" in u) return "N" + (u.next?.k ?? "-"); return "S" + (u.b ?? "?"); }`];
    const n = 2 + ri(4);
    for (let i = 0; i < n; i++) {
      switch (ri(6)) {
        case 0: lines.push(`  for (const u of xs) log += sh(area(u)) + desc(u) + ";";`); break;
        case 1: lines.push(`  for (const u of xs) if (u.k === "s") { if (u.b === undefined) u.b = "z"; else delete u.b; }`); break;
        case 2: lines.push(`  for (const u of xs) log += Object.keys(u).join("") + "|" + JSON.stringify(u).length + ";";`); break;
        case 3: lines.push(`  { const m = xs.map((u) => ({ ...u, extra: u.k })); log += m.map((o) => Object.keys(o).join("")).join(","); }`); break;
        case 4: lines.push(`  { const i = ${ri(4)} % xs.length; const u = xs[i]!; if (u.k === "t") { u.p[0] += 0.5; u.q = u.q === null ? -1 : null; } else if (u.k === "c") xs[i] = { k: "s", a: u.r }; log += desc(xs[i]!); }`); break;
        default: lines.push(`  log += xs.filter((u): u is Extract<${id}, { k: "c" }> => u.k === "c").map((c) => sh(c.r)).join("+") + xs.reduce((s, u) => s + (u.k === "n" ? u.v : 0), 0);`); break;
      }
    }
    lines.push(`  console.log(\`$NAME \${log}\`);`);
    return { decls, lines };
  },
  boundary(G) {
    const { ri, pick } = G;
    const lines = [`  const out: string[] = [];`,
      `  function wide(xs: (number | string)[], add: number | string): number { xs.push(add); let s = 0; for (const x of xs) s += typeof x === "number" ? x : x.length; return s; }`,
      `  function opt(a: number, b?: number, ...r: (number | undefined)[]): string { return sh(a) + "/" + (b === undefined ? "u" : sh(b)) + "/" + r.map((x) => x === undefined ? "u" : sh(x)).join(","); }`,
      `  function ret(k: number): number | string | null | number[] { return k % 4 === 0 ? k / 3 : k % 4 === 1 ? "r" + k : k % 4 === 2 ? null : [k, -0]; }`,
      `  const fns: ((x: number) => number | string)[] = [(x) => x * 2, (x) => "f" + x, (x): number => x | 0, Math.abs, (x) => String(x).length];`];
    const n = 3 + ri(5);
    for (let i = 0; i < n; i++) {
      switch (ri(5)) {
        case 0: lines.push(`  { const a: number[] = [${G.edge()}, ${ri(9)}.5]; out.push(sh(wide(a, ${pick([`"str"`, "2.5", "-0"])})), String(a.length), a.map(String).join(";")); }`); break;
        case 1: lines.push(`  out.push(opt(${pick(["1", "1, 2", "1, undefined, 3", "-0, -0, undefined, -0", "NaN, 2, 3, 4"])}));`); break;
        case 2: lines.push(`  for (let k = 0; k < ${2 + ri(6)}; k++) { const v = ret(k); out.push(v === null ? "null" : typeof v === "object" ? v.map(sh).join("&") : typeof v === "number" ? sh(v) : v); }`); break;
        case 3: lines.push(`  out.push(fns.map((f) => { const r = f(${G.edge()}); return typeof r === "number" ? sh(r) : r; }).join(","));`); break;
        default: lines.push(`  { const vs: unknown[] = [${G.edge()}, ${G.strLit()}, null, undefined, [1], { a: 1 }, true]; out.push(vs.map((v) => typeof v === "number" ? sh(v) : typeof v === "string" ? v.length : Array.isArray(v) ? "arr" + v.length : v === null ? "nul" : typeof v).join(",")); }`); break;
      }
    }
    lines.push(`  console.log(\`$NAME \${out.join(" ")}\`);`);
    return { lines };
  },
  thisy(G) {
    const { ri, pick } = G;
    const id = G.fresh("T");
    const decls = [`class ${id} { n = ${ri(5)}; lg: string[] = []; inc = (d: number): number => { this.n += d; return this.n; }; static made = 0; constructor() { ${id}.made++; }`,
      `  run(xs: number[]): number { return xs.map((x) => this.inc(x)).reduce((a, b) => a + b, 0); }`,
      `  later(): () => string { const self = this; return function (): string { return "L" + self.n; }; }`,
      `  rec(k: number): number { return k <= 0 ? this.n : k % 2 === 0 ? this.rec(k - 1) + 1 : ${id}.odd(this, k - 1); }`,
      `  static odd(t: ${id}, k: number): number { return t.rec(k) * 2; }`,
      `  each(f: (x: number, self: ${id}) => void): void { for (let i = 0; i < 3; i++) f(i, this); }`, `}`];
    const lines = [`  const a = new ${id}();`, `  const b = new ${id}();`, `  const out: string[] = [];`, `  const inc = a.inc;`];
    const n = 3 + ri(5);
    for (let i = 0; i < n; i++) {
      switch (ri(6)) {
        case 0: lines.push(`  out.push(String(inc(${ri(5)})), String(a.n), String(b.n));`); break;
        case 1: lines.push(`  out.push(String(${pick(["a", "b"])}.run([${ri(4)}, ${ri(4)}, 0.5])));`); break;
        case 2: lines.push(`  { const l = a.later(); a.n = ${ri(9)}; out.push(l()); }`); break;
        case 3: lines.push(`  out.push(String(${pick(["a", "b"])}.rec(${ri(9)})));`); break;
        case 4: lines.push(`  ${pick(["a", "b"])}.each((x, s) => { s.n += x; out.push(String(s === a)); });`); break;
        default: lines.push(`  { const fs = [a.inc, b.inc, inc]; out.push(fs.map((f, j) => f(j)).join("+")); }`); break;
      }
    }
    lines.push(`  console.log(\`$NAME \${out.join(",")} \${${id}.made}\`);`);
    return { decls, lines };
  },
};
