// Optimization pipeline family (release's M3: inline, specialize-access, sroa-array, gvn-fold, narrow-int, licm-bce):
// algebraic identities that fail under -0 / NaN, loop invariant hoisting under aliasing, bounds check elimination when the loop changes length, accumulators crossing 2^31 / 2^53,
// local arrays alternately escaping and not, multi-shape access of structural types (literals, class instances, getters), various instantiations of generics.
// Values come in through parameters or array elements so both constant folding and run-time paths are covered (the same expression computed each way).

export const optSnippets = {
  /** Algebraic identities: the same operations on constants and on "opaque" parameter values must agree with each other and with Node. */
  algebra(G) {
    const { ri, pick } = G;
    const vals = Array.from({ length: 2 + ri(3) }, () => pick(["-0", "0", "NaN", "Infinity", "-Infinity", "2147483648", "-2147483648", "0.5", "-1", "4294967295", "1e300", "5e-324"]));
    const ops = Array.from({ length: 3 + ri(5) }, () => pick(["x + 0", "x - 0", "0 - x", "-x", "x * 0", "x * 1", "x / 1", "x * -1", "x - x", "x / x", "x % 1", "x % x",
      "(x | 0)", "(x >>> 0)", "(x >> 0)", "~~x", "x + -0", "-0 - x", "(x === x ? 1 : 0)", "(x !== x ? 1 : 0)", "(x < x ? 1 : 0)", "(x >= x ? 1 : 0)", "Math.max(x, -0)", "Math.min(x, 0)",
      "x * x", "x + x - x", "(x * 2) / 2", "Math.abs(x) * Math.sign(x)", "Math.round(x)", "Math.trunc(x)", "(x | 0) + (x >>> 0)", "x ** 0", "x ** 1", "Math.fround(x)", "(x ? 1 : 2)", "(!x ? 3 : 4)"]));
    const lines = [`  const out: string[] = [];`, `  function op(x: number): string { return [${ops.join(", ")}].map(sh).join(","); }`];
    for (const v of vals) lines.push(`  { const x = ${v}; out.push([${ops.join(", ")}].map(sh).join(",") + "/" + op(${v}) + "/" + op([${v}][0]!)); }`);
    lines.push(`  console.log(\`$NAME \${out.join(" ")}\`);`);
    return { lines };
  },
  /** Invariant hoisting and bounds check elimination under aliasing: one array / object enters a loop by two names and the loop changes length or fields. */
  alias(G) {
    const { ri, pick } = G;
    const lines = [`  const out: string[] = [];`, `  type Bx = { v: number; w: number };`,
      `  function k1(a: number[], b: number[], n: number): number { let s = 0; for (let i = 0; i < n; i++) { a[i % a.length] = b[0]! + i; s += b[0]! * ${1 + ri(3)}; } return s; }`,
      `  function k2(a: (number | undefined)[], n: number): string { let r = ""; for (let i = 0; i < n; i++) { if (i === ${ri(4)}) a.length = Math.min(a.length, ${ri(3)}); const v = a[i]; r += v === undefined ? "u" : sh(v); if (i === ${ri(5)}) a.push(i * 0.5); } return r; }`,
      `  function k3(o: Bx, p: Bx, n: number): number { let s = 0; for (let i = 0; i < n; i++) { s += o.v; p.v = p.v + ${pick(["1", "0.5", "o.w"])}; } return s + o.v; }`,
      `  function k4(a: number[]): number { let s = 0; for (const x of a) { s += x; if (a.length < ${4 + ri(4)}) a.push(x + 1); } return s; }`];
    const n = 2 + ri(4);
    for (let i = 0; i < n; i++) {
      switch (ri(5)) {
        case 0: { const sameArr = ri(2) === 0; lines.push(`  { const x = [${ri(5)}, ${ri(5)}, 1.5]; const y = ${sameArr ? "x" : "[3, 4]"}; out.push(sh(k1(x, y, ${1 + ri(6)})) + ":" + x.map(sh).join(",")); }`); break; }
        case 1: lines.push(`  { const x: (number | undefined)[] = [${ri(5)}, undefined, ${ri(5)}, -0]; out.push(k2(x, ${2 + ri(5)}) + ":" + x.length); }`); break;
        case 2: { const same = ri(2) === 0; lines.push(`  { const o: Bx = { v: ${ri(5)}, w: ${ri(3)} }; out.push(sh(k3(o, ${same ? "o" : "{ v: 1, w: 2 }"}, ${1 + ri(5)})) + ":" + sh(o.v)); }`); break; }
        case 3: lines.push(`  { const x = [${ri(5)}, ${ri(5)}]; out.push(sh(k4(x)) + ":" + x.length); }`); break;
        default: lines.push(`  { const m = [[1, 2], [3, 4]]; const r = m[${ri(2)}]!; for (let i = 0; i < 4; i++) { m[i % 2]![i % 2] = i + 0.25; r.push(r.length); if (r.length > 6) break; } out.push(m.map((q) => q.map(sh).join("+")).join("|")); }`); break;
      }
    }
    lines.push(`  console.log(\`$NAME \${out.join(" ")}\`);`);
    return { lines };
  },
  /** Accumulators crossing 2^31 / 2^53; one loop variable used in both integer and float arithmetic; multiply / shift chains. */
  narrow(G) {
    const { ri, pick } = G;
    const start = () => pick(["0", "1", "2147483000", "-2147483000", "1073741824", "65535", "46340", "9007199254740000"]);
    const step = () => pick(["1", "7", "65536", "2147483647", "0.5", "-3", "1048576", "i", "i * i", "i * 65537", "(i << 20)", "(i | 0) * 46341"]);
    const lines = [`  const out: string[] = [];`];
    const n = 2 + ri(4);
    for (let k = 0; k < n; k++) {
      const v = G.fresh("s");
      lines.push(`  let ${v} = ${start()};`, `  for (let i = 0; i < ${2 + ri(30)}; i++) {`, `    ${v} ${pick(["+=", "-=", "+="])} ${step()};`);
      if (ri(2)) lines.push(`    if (${v} > ${pick(["2147483647", "4294967295", "1e9", "9007199254740991"])}) out.push("o" + i);`);
      if (ri(3) === 0) lines.push(`    ${v} = ${pick([`${v} | 0`, `${v} % 1000000007`, `${v} >>> 1`, `Math.floor(${v} / 3)`, `${v} * 1`])};`);
      lines.push(`  }`, `  out.push(sh(${v}), sh(${v} | 0), sh(${v} % 7), String(Number.isInteger(${v})), sh(${v} * 2 - ${v}));`);
    }
    lines.push(`  console.log(\`$NAME \${out.join(",")}\`);`);
    return { lines };
  },
  /** Local arrays: after destructuring / index access they sometimes escape into a closure or outer container and are then rewritten. */
  sroa(G) {
    const { ri, pick, chance } = G;
    const lines = [`  const keep: number[][] = [];`, `  const fs: (() => string)[] = [];`, `  let log = "";`];
    const n = 2 + ri(4);
    for (let i = 0; i < n; i++) {
      const a = G.fresh("a");
      lines.push(`  for (let i = 0; i < ${1 + ri(4)}; i++) {`, `    const ${a} = [i, ${G.edge()}, i * 2];`);
      if (chance(0.5)) lines.push(`    const [p, q = 9] = ${a};`, `    log += (p === undefined ? "u" : sh(p)) + sh(q);`);
      if (chance(0.5)) lines.push(`    if (i % 2 === ${ri(2)}) keep.push(${a});`);
      if (chance(0.5)) lines.push(`    if (i === ${ri(3)}) fs.push(() => ${a}.map(sh).join("."));`);
      lines.push(`    ${a}[${ri(3)}] = ${pick(["i + 0.5", "-0", "NaN", `${a}[0]! + ${a}[2]!`])};`, `    ${a}.push(${a}.length);`, `    log += "|" + ${a}.map(sh).join(",");`, `  }`);
    }
    lines.push(`  for (const k of keep) k.push(-1);`, `  console.log(\`$NAME \${log} \${keep.map((k) => k.map(sh).join(",")).join(";")} \${fs.map((f) => f()).join(";")}\`);`);
    return { lines };
  },
  /** Multi-shape access of structural types: literals (different field order / extra fields), class instances (fields or getters), optional members, one function receiving them all. */
  shapes(G) {
    const { ri, pick } = G;
    const id = G.fresh("S");
    const decls = [`interface ${id} { x: number; y?: string; f(k: number): number }`,
      `class ${id}C implements ${id} { x = ${ri(9)}; f(k: number): number { return k + this.x; } }`,
      `class ${id}G implements ${id} { n = 0; get x(): number { this.n++; return this.n * 10; } y = "g"; f(k: number): number { return k * this.x; } }`,
      `class ${id}D extends ${id}C { override f(k: number): number { return super.f(k) * 2; } }`];
    const lit = () => pick([`{ x: ${ri(9)}, f: (k: number): number => k - 1 }`, `{ y: "ly", x: ${ri(9)}, f(k: number): number { return k * 3; } }`, `{ f: (k: number): number => k, x: -0, z: 5 } as ${id}`,
      `new ${id}C()`, `new ${id}G()`, `new ${id}D()`]);
    const lines = [`  const xs: ${id}[] = [${Array.from({ length: 2 + ri(4) }, lit).join(", ")}];`, `  const out: string[] = [];`,
      `  function rd(o: ${id}): string { return sh(o.x) + (o.y ?? "-") + sh(o.f(${ri(5)})) + sh(o.x); }`,
      `  for (let r = 0; r < ${1 + ri(3)}; r++) for (const o of xs) out.push(rd(o));`,
      `  const sp = { ...{ y: xs[0]!.y, x: xs[0]!.x }, x: 1 };`, `  out.push(sh(sp.x), String("y" in xs[${ri(2)}]!));`,
      `  const rec: Record<string, number> = { b: 1, 2: 2, a: 3, 1: 4, [${pick([`"z"`, `"10"`, `"-1"`, `"1.5"`, `"é"`, `"4294967295"`, `"4294967294"`])}]: 5 };`, `  rec["0"] = 6;`, `  out.push(Object.keys(rec).join("+"), JSON.stringify({ n: -0, m: NaN, u: undefined, s: ${G.strLit()} }));`,
      `  console.log(\`$NAME \${out.join(" ")}\`);`];
    return { decls, lines };
  },
  /** Generics: one generic function / class instantiated with number, string, unions, classes and arrays, with constraints and default type parameters. */
  generic(G) {
    const { ri, pick } = G;
    const id = G.fresh("Bx");
    const decls = [`class ${id}<T> { items: T[] = []; constructor(public0: T) { this.items.push(public0); } add(x: T): this { this.items.push(x); return this; } map<U>(f: (x: T) => U): ${id}<U> { const b = new ${id}<U>(f(this.items[0] as T)); for (let i = 1; i < this.items.length; i++) b.add(f(this.items[i] as T)); return b; } last(): T | undefined { return this.items[this.items.length - 1]; } }`,
      `function ${id}pick<T>(xs: T[], i: number): T | undefined { return xs[i]; }`,
      `function ${id}max<T extends { x: number }>(xs: T[]): T | null { let m: T | null = null; for (const o of xs) if (m === null || o.x > m.x) m = o; return m; }`,
      `function ${id}sw<A, B = A>(a: A, b: B): [B, A] { return [b, a]; }`];
    const val = () => pick([String(ri(9)), G.strLit(), "-0", "null", "true", "1.5"]);
    const lines = [`  const out: string[] = [];`, `  const show = (v: unknown): string => typeof v === "number" ? sh(v) : typeof v === "string" ? JSON.stringify(v) : String(v);`];
    const n = 2 + ri(4);
    for (let i = 0; i < n; i++) {
      switch (ri(5)) {
        case 0: lines.push(`  { const b = new ${id}<number>(${ri(9)}).add(${G.edge()}).add(-0); const c = b.map((x) => x * 2).map((x) => "s" + x); out.push(b.items.map(sh).join(","), c.items.join(","), show(c.last())); }`); break;
        case 1: { const v2 = () => pick([String(ri(9)), G.strLit(), "-0", "null", "1.5"]); lines.push(`  { const b = new ${id}<number | string | null>(${v2()}); b.add(${v2()}).add(${v2()}); out.push(b.items.map(show).join(","), show(b.map((x) => x === null ? 0 : typeof x).last())); }`); break; }
        case 2: lines.push(`  { out.push(show(${id}pick([${val()}, ${val()}], ${ri(3)})), show(${id}pick<number>([${G.edge()}, 2], ${ri(3)})), show(${id}pick([[1], [2, 3]], 1)?.length)); }`); break;
        case 3: lines.push(`  { const m = ${id}max([{ x: ${G.edge()} }, { x: ${ri(9)}, y: 1 }, { x: ${G.edge()} }]); out.push(m === null ? "null" : sh(m.x)); }`); break;
        default: lines.push(`  { const [a, b] = ${id}sw(${val()}, ${val()}); const [c, d] = ${id}sw<number>(${ri(9)}, ${G.edge()}); out.push(show(a), show(b), sh(c), sh(d)); }`); break;
      }
    }
    lines.push(`  console.log(\`$NAME \${out.join(" ")}\`);`);
    return { decls, lines };
  },
};
