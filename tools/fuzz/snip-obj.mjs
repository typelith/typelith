// Object family: inheritance chains (super calls, overrides, getters / setters, static members, field initialization order), destructuring with defaults and side-effecting getters (evaluation order),
// optional chaining / nullish coalescing / logical assignment (arguments not evaluated on short circuit), extended type lies (class downcasts, lying type predicates, non-null assertions, generic casts, covariant array reads).
// Rules followed: no static field writes through subclass class values, no .call of an overriding subclass method on a pure base instance; local classes do not rely on static state across calls.

export const objSnippets = {
  /** 2–4 level inheritance chain; each level may override m() (calling super.m()), override an accessor pair, add fields (initializers record order), read and write base static members. */
  inherit(G) {
    const { ri, pick, chance } = G;
    const id = G.fresh("C");
    const depth = 2 + ri(3);
    const decls = [];
    for (let d = 0; d < depth; d++) {
      const name = `${id}_${d}`, base = d ? `${id}_${d - 1}` : null;
      const ov = d ? "override " : "";
      const body = [];
      if (d === 0) body.push(`  static count = ${ri(3)};`, `  static lg: string[] = [];`, `  static note(s: string): void { ${id}_0.lg.push(s); }`, `  w${d}: number = ${ri(5)};`, `  #hid = ${ri(9)};`,
        `  get acc(): number { ${id}_0.note("g${d}"); return this.w0 + this.#hid; }`, `  set acc(v: number) { ${id}_0.note("s${d}"); this.#hid = v; }`, `  m(x: number): number { return x + this.w0; }`, `  hid(): number { return this.#hid; }`);
      else {
        body.push(`  w${d}: number = (${id}_0.note("i${d}"), ${ri(9)});`);
        if (chance(0.6)) body.push(`  ${ov}m(x: number): number { ${id}_0.note("m${d}"); return ${pick([`super.m(x + ${d}) * 2`, `super.m(x) - this.w${d}`, `x * ${d} + this.w0`, `super.m(super.m(x))`])}; }`);
        if (chance(0.4)) body.push(`  ${ov}get acc(): number { ${id}_0.note("G${d}"); return super.acc + ${d}; }`, `  ${ov}set acc(v: number) { ${id}_0.note("S${d}"); super.acc = v * ${d + 1}; }`);
        if (chance(0.3)) body.push(`  static make${d}(): ${name} { ${id}_0.count++; return new ${name}(${ri(5)}); }`);
      }
      const ctorArgs = d === 0 ? `k: number` : `k: number`;
      const ctor = d === 0 ? [`  constructor(${ctorArgs}) { ${id}_0.count++; this.w0 += k; ${id}_0.note("c0"); }`]
        : chance(0.7) ? [`  constructor(${ctorArgs}) { ${id}_0.note("b${d}"); super(k ${pick(["+ 1", "* 2", ""])}); this.w${d} += this.w0; ${id}_0.note("a${d}"); }`] : [];
      decls.push(`class ${name}${base ? ` extends ${base}` : ""} {`, ...body, ...ctor, `}`);
    }
    const last = `${id}_${depth - 1}`;
    const lines = [`  const xs: ${id}_0[] = [${Array.from({ length: 2 + ri(3) }, () => `new ${id}_${ri(depth)}(${ri(5)})`).join(", ")}];`, `  const out: string[] = [];`,
      `  for (const o of xs) {`, `    out.push(String(o.m(${ri(5)})));`, `    o.acc = o.acc + ${ri(4)};`, `    out.push(String(o.acc), String(o.hid()), String(o instanceof ${last}));`, `  }`,
      `  const s: ${id}_0 = ${pick(["xs[0]!", "xs[xs.length - 1]!"])};`, `  out.push(String(${id}_0.count), String(${last}.count), String(s.w0));`,
      `  console.log(\`$NAME \${out.join(",")} \${${id}_0.lg.join("")}\`);`];
    return { decls, lines };
  },
  /** Destructuring: defaults evaluated only for undefined, getter order, nesting and rest, destructuring from a generator (return called when not exhausted), parameter destructuring. */
  destruct(G) {
    const { ri, pick, chance } = G;
    const v = () => pick(["undefined", "null", "0", String(ri(9)), "-0"]);
    const lines = [`  let log = "";`, `  function d<T>(t: string, x: T): T { log += t; return x; }`,
      `  const src = { get a(): number | null | undefined { log += "A"; return ${v()} as number | null | undefined; }, get b(): number | undefined { log += "B"; return ${pick(["undefined", "2"])}; }, c: { e: ${pick(["undefined", "5"])} as number | undefined, f: [${ri(3)}, undefined] as (number | undefined)[] } };`,
      `  function* gen(): Generator<number, void, undefined> { try { log += "g0"; yield ${ri(5)}; log += "g1"; yield ${ri(5)}; log += "g2"; yield 9; } finally { log += "GF"; } }`];
    const n = 2 + ri(5);
    for (let i = 0; i < n; i++) {
      const x = G.fresh("x"), y = G.fresh("y"), z = G.fresh("z");
      switch (ri(7)) {
        case 0: lines.push(`  { const { b: ${x} = d("db", 9), a: ${y} = d("da", 7) } = src; log += "|" + ${x} + "," + ${y}; }`); break;
        case 1: lines.push(`  { const { c: { e: ${x} = d("de", 3), f: [${y} = d("df0", 1), ${z} = d("df1", 2)] } } = src; log += "|" + ${x} + ${y} + ${z}; }`); break;
        case 2: lines.push(`  { const [${x} = d("d0", -1), ${y} = d("d1", -2)] = gen(); log += "|" + ${x} + "," + ${y}; }`); break;
        case 3: lines.push(`  { const [${x}, ...${y}] = gen(); log += "|" + ${x} + "," + ${y}.length; }`); break;
        case 4: lines.push(`  { let ${x} = ${ri(5)}, ${y} = ${ri(5)}; [${x}, ${y}] = [${y}, d("sw", ${x})]; log += "|" + ${x} + ${y}; }`); break;
        case 5: lines.push(`  { const k = (s: string): string => d("k" + s, s); const o: Record<string, number> = { p: 1, q: 2 }; const { [k("p")]: ${x} = d("dp", 0), [k("r")]: ${y} = d("dr", 4) } = o; log += "|" + ${x} + ${y}; }`); break;
        default: lines.push(`  { const f = ({ u = d("du", 1), w }: { u?: number; w: number }, [${z} = d("dz", 8)]: number[] = []): number => u * 10 + w + ${z}; log += "|" + f({ w: ${ri(5)} }) + "," + f({ u: ${ri(5)}, w: 1 }, [${chance(0.5) ? "3" : ""}]); }`); break;
      }
    }
    lines.push(`  console.log(\`$NAME \${log}\`);`);
    return { lines };
  },
  /** Optional chaining / ?? / logical assignment: call arguments not evaluated on short circuit, narrowing on unions, linked lists and optional methods. */
  optional(G) {
    const { ri, pick } = G;
    const id = G.fresh("N");
    const decls = [`type ${id} = { v: number | null; next?: ${id} | undefined; f?: ((x: number) => number) | undefined; tag?: string };`];
    const node = (d) => {
      if (d <= 0) return pick(["undefined", `{ v: ${pick(["null", String(ri(5)), "0"])} }`]);
      return `{ v: ${pick(["null", String(ri(5)), "-0"])}, next: ${node(d - 1)}${pick(["", `, f: (x: number) => x * ${ri(4)}`, ", f: undefined"])}${pick(["", `, tag: ${G.strLit()}`])} }`;
    };
    const lines = [`  let log = "";`, `  function d<T>(t: string, x: T): T { log += t; return x; }`, `  const ns: (${id} | null | undefined)[] = [${node(2)}, ${node(3)}, null, undefined, ${node(1)}];`,
      `  let u = ((): number | string | null | undefined => ${pick(["null", "undefined", "0", '""', '"x"', "5"])})();`, `  let b = ((): boolean | undefined => ${pick(["undefined", "true", "false"])})();`];
    lines.push(`  for (const n of ns) {`, `    log += "[" + (n?.next?.next?.v ?? "nv") + "," + (n?.f?.(d("a", ${ri(5)})) ?? "nf") + "," + (n?.next?.f?.(1) ?? "-") + "," + (n?.tag?.length ?? "t") + "," + (n?.v ?? d("dv", 7)) + "]";`,
      `    u ${pick(["??=", "||=", "&&="])} d("u", ${pick(['"y"', "0", "3"])});`, `    b ${pick(["??=", "||=", "&&="])} d("b", ${pick(["true", "false"])});`, `    log += String(u) + String(b);`,
      `    const w = n?.v ?? n?.next?.v ?? null;`, `    log += w === null ? "N" : typeof w === "number" ? sh(w) : "?";`, `  }`);
    lines.push(`  const arr = ((): (${id} | undefined)[] | undefined => ${pick(["undefined", "[]", `[${node(1)}]`])})();`, `  log += String(arr?.[0]?.v ?? "e") + String(arr?.length);`,
      `  console.log(\`$NAME \${log}\`);`);
    return { decls, lines };
  },
  /** Extended type lies: R1 requires a catchable TypeError at the lie; the Node oracle writes an explicit throw on the same line. */
  lies(G) {
    const { ri, pick } = G;
    const id = G.fresh("L");
    const decls = [`class ${id}A { a = ${ri(9)}; ma(): number { return this.a; } }`, `class ${id}B extends ${id}A { b = ${ri(9)}; mb(): number { return this.b + this.a; } }`, `class ${id}C { a = 1; c = "c"; ma(): number { return 2; } }`];
    const lines = [`  let out = "";`, `  function cast<T>(x: unknown): T { return x as T; }`];
    const throwN = () => `((): never => { throw new TypeError("lie"); })()`;
    const cases = ri(3) + 2;
    for (let i = 0; i < cases; i++) {
      const k = ri(7);
      const lie = G.chance(0.6);
      let stmt, node;
      switch (k) {
        case 0: { const src = lie ? pick([`new ${id}A()`, `new ${id}C()`, `{ a: 1 }`, `null`, `"s"`]) : `new ${id}B()`;
          stmt = `const o = (${src} as unknown) as ${id}B; out += " " + o.mb();`; node = `const o: ${id}B = ${throwN()}; out += " " + o.mb();`; break; }
        case 1: { const src = lie ? pick([`{ a: 1 }`, `7`, `"a"`]) : pick([`new ${id}B()`, `new ${id}A()`]);
          stmt = `const o = cast<${id}A>(${src}); out += " " + o.ma();`; node = `const o: ${id}A = ${throwN()}; out += " " + o.ma();`; break; }
        case 2: { const val = lie ? pick([`"s"`, "true", "null", "undefined", "[1]"]) : pick(["3", "-0", "NaN"]);
          stmt = `const n = cast<number>(${val}); out += " " + sh(n + 1);`; node = `const n: number = ${throwN()}; out += " " + sh(n + 1);`; break; }
        case 3: { stmt = `const m = new Map<string, number>([["k", 1]]); out += " " + (m.get(${lie ? '"zz"' : '"k"'})! + 1);`; node = `out += " " + ${throwN()};`; break; }
        case 4: { const src = lie ? `new ${id}A()` : `new ${id}B()`;
          stmt = `const isB = (x: ${id}A): x is ${id}B => true; const o: ${id}A = ${src}; if (isB(o)) out += " " + o.mb(); else out += " no";`; node = `out += " " + ${throwN()};`; break; }
        case 5: { const v = lie ? pick([`"s"`, "null", "{}"]) : pick(["2", "-0.5"]);
          stmt = `const nums: number[] = [1, 2]; const w: unknown[] = nums; w.push(${v}); const r = nums[2]!; out += " " + sh(r * 2);`; node = `out += " " + ${throwN()};`; break; }
        default: {
          // f(1) returns string but the type says number: the return value check of the indirect call (R1 dynamic function return) throws before typeof.
          stmt = `const f = ((x: unknown): string => typeof x) as unknown as (x: number) => number; out += " " + typeof f(1);`;
          node = `out += " " + ${throwN()};`; break; }
      }
      const isLie = lie || k === 6;
      lines.push(`  try {`, isLie ? `    ${stmt} //@node: ${node}` : `    ${stmt}`, `  } catch (e) {`, `    out += e instanceof TypeError ? " TE" : " other:" + tg(e);`, `  }`);
    }
    lines.push(`  console.log(\`$NAME\${out}\`);`);
    return { decls, lines };
  },
  /** Static members: read through subclasses and typeof Base values (walking the base chain), static getters / private statics, subclass redeclaring static fields, this in static methods,
   *  static blocks and initialization order, class name. Writes only through the declaring class name (a write through a subclass class value landing in the base slot is a registered deviation). */
  statics(G) {
    const { ri, pick, chance } = G;
    const id = G.fresh("St");
    const decls = [`class ${id}B { static lg: string[] = []; static count = ${ri(4)}; static label = "b"; static #sec = ${ri(9)}; static k2 = ${id}B.count * 2;`,
      `  static { ${id}B.lg.push("blkB" + ${id}B.k2); }`,
      `  static get sec(): number { return ${id}B.#sec + 1; } static set sec(v: number) { ${id}B.#sec = v * 2; }`,
      `  static describe(): string { return this.name + "(" + this.label + "," + this.count + ")"; }`,
      `  static twice(n: number): number { return n * 2 + ${id}B.count; } inst(): string { return "i" + ${id}B.count; } }`,
      `class ${id}M extends ${id}B { ${chance(0.6) ? `static override label = "m";` : ""} ${chance(0.4) ? `static override count = 100;` : ""} static { ${id}B.lg.push("blkM"); }`,
      `  static override twice(n: number): number { return super.twice(n) + 1; } static mid(): string { return super.describe() + "!"; } }`,
      `class ${id}L extends ${id}M { ${chance(0.4) ? `static override label = "l";` : ""} }`];
    const cls = () => pick([`${id}B`, `${id}M`, `${id}L`]);
    const lines = [`  const out: string[] = [];`, `  const cs: (typeof ${id}B)[] = [${id}B, ${id}M, ${id}L];`];
    for (let i = 0; i < 3 + ri(6); i++) {
      switch (ri(8)) {
        case 0: lines.push(`  out.push(cs.map((c) => c.describe()).join(" "));`); break;
        case 1: lines.push(`  ${id}B.count${pick(["++", " += 3", " = -1"])};`); break;
        case 2: lines.push(`  out.push(String(${cls()}.twice(${ri(5)})), String(${cls()}.count), ${cls()}.label);`); break;
        case 3: lines.push(`  ${id}B.sec = ${ri(9)}; out.push(String(${cls()}.sec));`); break;
        case 4: lines.push(`  out.push(${id}M.mid(), ${id}L.mid());`); break;
        case 5: lines.push(`  out.push(new (${pick(["cs[0]!", "cs[1]!", "cs[2]!"])})().inst(), ${cls()}.name);`); break;
        case 6: lines.push(`  { const c = cs[${ri(3)}]!; out.push(c.describe(), String(c.twice(1)), String(c === ${cls()})); }`); break;
        default: lines.push(`  out.push(String(${id}B.k2), ${id}B.lg.join("/"));`); break;
      }
    }
    lines.push(`  console.log(\`$NAME \${out.join(",")}\`);`);
    return { decls, lines };
  },
  /** Lies on structural / literal / tuple / function types: each lie on its own line,
   *  which either throws TE (at the lie) or gives V8's output as is; only neither is a finding (the driver picks per line). */
  lies2(G) {
    const { ri, pick, chance } = G;
    const lines = [`  const show = (v: unknown): string => typeof v === "number" ? sh(v) : typeof v === "string" ? JSON.stringify(v) : String(v);`];
    for (let i = 0; i < 2 + ri(5); i++) {
      const lie = chance(0.7);
      const [stmt] = pick([
        [`const v = (${lie ? pick([`"c"`, "1", "null", `"A"`]) : `"a"`} as unknown) as "a" | "b"; r = v.toUpperCase();`],
        [`const t = (${lie ? pick(["false", "1", `"true"`]) : "true"} as unknown) as true; r = show(t === true) + typeof t;`],
        [`const n = (${lie ? pick(["2", "-0", `"1"`]) : "1"} as unknown) as 1; r = show(n + 1);`],
        [`const tp = (${lie ? pick(["[]", `["a", 1]`, "[1]", "{ 0: 1, length: 2 }"]) : `[1, "s"]`} as unknown) as [number, string]; r = show(tp[0] * 2) + show(tp[1].length) + tp.length;`],
        [`const tq = (${lie ? pick(["[]", `[undefined]`]) : "[7]"} as unknown) as readonly [number]; r = show(tq[0] + 1) + tq.length;`],
        [`const o = (${lie ? pick([`{ a: { b: 1 } }`, `{ a: null }`, `{ a: {} }`, `{}`]) : `{ a: { b: "xy" } }`} as unknown) as { a: { b: string } }; r = show(o.a.b.length);`],
        [`const o = (${lie ? pick([`{ a: "x" }`, `{ a: null }`]) : `{ a: 2 }`} as unknown) as { a?: number }; r = show((o.a ?? 0) + 1);`],
        [`const f = ((${lie ? pick([`(): string => "s"`, `(): null => null`, `(): number[] => [1]`]) : `(): number => 3`}) as unknown) as () => number; r = show(f() + 1);`],
        [`const g = (((x: string): number => x.length) as unknown) as (x: ${lie ? "number" : "string"}) => number; r = show(g(${lie ? "5" : `"abc"`}));`],
        [`const arr = ([${lie ? pick([`"x"`, "1", "null"]) : `"a"`}] as unknown) as ("a" | "b")[]; r = arr[0]!.toUpperCase();`],
        [`const m = (new Map<string, unknown>([["k", ${lie ? pick(["1", "null", "[1]"]) : `"v"`}]]) as unknown) as Map<string, string>; r = show(m.get("k")!.length);`],
        [`const isS = (x: unknown): x is string => ${lie ? "true" : `typeof x === "string"`}; const u: unknown = ${pick(["5", `"q"`, "null"])}; if (isS(u)) r = show(u.length); else r = "no";`],
        [`const e = (${lie ? pick([`"x"`, "4", "{}"]) : "new RangeError(\"r\")"} as unknown) as Error; r = typeof e.message + (e instanceof RangeError);`],
      ]);
      const line = `  { let r = ""; try { ${stmt} } catch (e) { r = e instanceof TypeError ? "TE" : "other:" + tg(e); } console.log(\`$NAME L${i} \${r}\`); }`;
      // `??` asks for a missing value before the value is checked against its type: null takes the default, as in JavaScript
      // and a string is what the predicate says it is.
      const asInNode = !lie || stmt.startsWith("const o = ({ a: null } as unknown) as { a?: number }") || /^const isS = .*const u: unknown = "q";/.test(stmt);
      lines.push(asInNode ? line : `${line} //@node: console.log("$NAME L${i} TE");`);
    }
    return { lines };
  },
  /** Lies inside containers: the conversion checks only the container, elements are checked when consumed as the narrow type (R1 / R1′); memory safety requires a throw before reading by the wrong class layout. */
  deeplies(G) {
    const { ri, pick } = G;
    const id = G.fresh("Q");
    const decls = [`class ${id}A { a = ${ri(9)}; ma(): number { return this.a; } }`, `class ${id}B extends ${id}A { b = ${ri(9)} + 0.5; mb(): number { return this.b * 2; } }`,
      `class ${id}Box<T> { v: T; constructor(v: T) { this.v = v; } get(): T { return this.v; } }`];
    const lines = [`  let out = "";`];
    const throwN = `((): never => { throw new TypeError("lie"); })()`;
    for (let i = 0; i < 2 + ri(4); i++) {
      const lie = G.chance(0.6);
      const src = lie ? pick([`new ${id}A()`, `{ a: 1, b: 2 }`, `"s"`, `7`]) : `new ${id}B()`;
      const [setup, use] = pick([
        [`const xs = [${src}] as unknown as ${id}B[];`, `out += " " + xs[0]!.mb();`],
        [`const m = new Map<string, unknown>([["k", ${src}]]) as unknown as Map<string, ${id}B>;`, `out += " " + m.get("k")!.mb();`],
        [`const bx = new ${id}Box<unknown>(${src}) as unknown as ${id}Box<${id}B>;`, `out += " " + bx.get().mb();`],
        [`const f = ((x: ${id}B): number => x.mb()) as unknown as (x: unknown) => number;`, `out += " " + f(${src});`],
        [`const o = { k: ${src} as unknown } as unknown as { k: ${id}B };`, `out += " " + o.k.b;`],
        [`const ns = [${lie ? pick([`"s"`, "null", "true", "{}"]) : "2.5"}] as unknown as number[];`, `out += " " + sh(ns[0]! * 2);`],
        [`const t = [1, ${src}] as unknown as [number, ${id}B];`, `out += " " + t[1].mb();`],
      ]);
      lines.push(`  try {`, `    ${setup}`, lie ? `    ${use} //@node: out += " " + ${throwN};` : `    ${use}`, `  } catch (e) {`, `    out += e instanceof TypeError ? " TE" : " other:" + tg(e);`, `  }`);
    }
    lines.push(`  console.log(\`$NAME\${out}\`);`);
    return { decls, lines };
  },
};
