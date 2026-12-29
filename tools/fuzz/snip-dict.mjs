// Dictionary and receiver family: Record / index signatures (order of integer-like keys, in, delete, keys / values / entries, spread, destructuring), union-typed receivers
// (same-named method on A | B, unions of different instantiations of a generic class), objects of intersection types, typed arrays (out-of-bounds writes, clamping and wrapping, Float32 rounding,
// subarray shared storage, DataView endianness).

export const dictSnippets = {
  dict(G) {
    const { ri, pick } = G;
    const key = () => pick([`"a"`, `"b"`, `"10"`, `"2"`, `"-1"`, `"1.5"`, `"__proto__x"`, `"length"`, `"é"`, `"01"`, `"4294967295"`, `"0"`]);
    const val = () => pick([String(ri(9)), G.edge(), G.strLit()]);
    const lines = [`  const d: Record<string, number | string | undefined> = { ${Array.from({ length: 1 + ri(4) }, () => `${key()}: ${val()}`).filter((x, i, a) => a.findIndex((y) => y.split(":")[0] === x.split(":")[0]) === i).join(", ")} };`,
      `  let log = "";`, `  const sv = (v: number | string | undefined): string => v === undefined ? "U" : typeof v === "number" ? sh(v) : JSON.stringify(v);`];
    const n = 3 + ri(7);
    for (let i = 0; i < n; i++) {
      switch (ri(9)) {
        case 0: lines.push(`  d[${key()}] = ${val()};`); break;
        case 1: lines.push(`  log += "h" + (${key()} in d) + sv(d[${key()}]);`); break;
        case 2: lines.push(`  delete d[${key()}];`); break;
        case 3: lines.push(`  log += "K" + Object.keys(d).join(",") + "V" + Object.keys(d).map((k) => sv(d[k])).join(",");`); break;
        case 4: lines.push(`  for (const k of Object.keys(d)) { log += k + "=" + sv(d[k]) + ";"; if (k === ${key()}) d[k + "x"] = 1; }`); break;
        case 5: lines.push(`  { const e: Record<string, number | string | undefined> = { ...d, ${key()}: ${val()} }; log += "S" + Object.keys(e).length + sv(e[${key()}]); }`); break;
        case 6: lines.push(`  { const { a = "da", b: bb = "db", ...rest } = d; log += "D" + sv(a) + sv(bb) + Object.keys(rest).join("+"); }`); break;
        case 7: lines.push(`  { const k = ${key()}; const cur = d[k]; d[k] = typeof cur === "number" ? cur + 1 : (cur ?? "") + "!"; log += sv(d[k]); }`); break;
        default: lines.push(`  log += JSON.stringify(d);`); break;
      }
    }
    lines.push(`  console.log(\`$NAME \${JSON.stringify(Object.keys(d))} \${log}\`);`);
    return { lines };
  },
  receivers(G) {
    const { ri, pick } = G;
    const id = G.fresh("R");
    const decls = [`class ${id}A { tag = "A"; v: number; constructor(v: number) { this.v = v; } get(): number { return this.v; } both(x: number): string { return this.tag + (x + this.v); } }`,
      `class ${id}B { tag = "B"; w = ${ri(5)}; extra: string[] = []; get(): number { return this.w * 10; } both(x: number): string { this.extra.push("e" + x); return this.tag + x + this.extra.length; } }`,
      `class ${id}Box<T> { constructor(public0: T) { this.val = public0; } val: T; peek(): T { return this.val; } put(v: T): void { this.val = v; } }`,
      `type ${id}Named = { name: string } & { id: number } & { get(): number };`];
    const lines = [`  const xs: (${id}A | ${id}B)[] = [${Array.from({ length: 2 + ri(3) }, () => pick([`new ${id}A(${G.edge()})`, `new ${id}B()`])).join(", ")}];`, `  const out: string[] = [];`];
    const n = 2 + ri(5);
    for (let i = 0; i < n; i++) {
      switch (ri(5)) {
        case 0: lines.push(`  for (const x of xs) out.push(sh(x.get()), x.both(${ri(5)}), x.tag);`); break;
        case 1: lines.push(`  for (const x of xs) out.push(x instanceof ${id}A ? "a" + sh(x.v) : "b" + x.extra.join(""));`); break;
        case 2: lines.push(`  { const bs: (${id}Box<number> | ${id}Box<string>)[] = [new ${id}Box(${ri(9)}), new ${id}Box(${G.strLit()}), new ${id}Box(${G.edge()})]; for (const b of bs) { const p = b.peek(); out.push(typeof p === "number" ? sh(p) : JSON.stringify(p)); } }`); break;
        case 3: lines.push(`  { const b = new ${id}Box<number | string | null>(${pick(["null", "1", '"s"'])}); for (let k = 0; k < 3; k++) { const p = b.peek(); b.put(p === null ? k : typeof p === "number" ? "n" + p : null); } out.push(String(b.peek())); }`); break;
        default: lines.push(`  { const o: ${id}Named = { name: ${G.strLit()}, id: ${ri(9)}, get(): number { return this.id * 2; } }; const p = { ...{ name: o.name, id: o.id } }; out.push(o.name + o.id + o.get() + Object.keys(p).join("") + typeof p.id); }`); break;
      }
    }
    lines.push(`  console.log(\`$NAME \${out.join(",")}\`);`);
    return { decls, lines };
  },
  /** Static types disagreeing with run-time values under structural subtyping: wide objects / class instances / literals with methods spread, rest, Object.assign,
   *  Object.keys, JSON, in through a narrow static type. Only sources whose run-time key order matches the static member order with extra keys last are generated: key order following the static type is a known unfixed finding
   *  (own/fuzz-spread-key-order), so is Object.assign dropping extra run-time keys (own/fuzz-assign-width); `in` is asked only about data members and literal
   *  methods: having no prototype chain is a registered deviation. */
  structural(G) {
    const { ri, pick } = G;
    const id = G.fresh("W");
    const decls = [`class ${id}C { a = ${ri(9)}; b = ${G.strLit()}; z = ${ri(9)}; get g(): number { return this.a * 2; } m(): number { return this.a + 1; } }`,
      `class ${id}D extends ${id}C { e = -0; override m(): number { return 7; } }`];
    const src = () => pick([`{ a: ${ri(9)}, b: ${G.strLit()}, z: ${ri(9)} }`, `{ a: ${ri(9)}, b: ${G.strLit()} }`, `new ${id}C()`, `new ${id}D()`,
      `{ a: ${ri(9)}, b: ${G.strLit()}, f(): number { return 4; } }`, `{ a: -0, b: "", q: [1, 2], r: null }`]);
    const lines = [`  const out: string[] = [];`];
    for (let i = 0; i < 2 + ri(5); i++) {
      lines.push(`  { const w0 = ${src()}; const w: { a: number; b: string } = w0;`);
      switch (ri(7)) {
        case 0: lines.push(`    const s = { ...w }; out.push(Object.keys(s).join("+"), JSON.stringify(s));`); break;
        case 1: lines.push(`    const s = { c: ${ri(9)}, ...w }; out.push(Object.keys(s).join("+"), String(s.a));`); break;
        case 2: lines.push(`    const { a, ...r } = w; out.push(String(a), Object.keys(r).join("+"));`); break;
        case 3: lines.push(`    const t: Record<string, unknown> = { k: 1, ...w }; out.push(Object.keys(t).join("+"));`); break;
        case 4: lines.push(`    out.push(Object.keys(w).join("+"), JSON.stringify(w), String(Object.hasOwn(w, "z")));`); break;
        case 5: lines.push(`    out.push(["a", "b", "z", "e", "f", "q"].map((k) => String(k in w)).join(""));`); break;
        default: lines.push(`    const v: { a: number; m?: () => number } = w0 as { a: number }; out.push(String(typeof v.m));`); break;
      }
      lines.push(`  }`);
    }
    lines.push(`  console.log(\`$NAME \${out.join(" ")}\`);`);
    return { decls, lines };
  },
  /** Subclasses of builtin classes: Map / Set / WeakMap overriding get / set / has / add / delete, calls through the base type, entries at construction, iteration;
   *  name / message / cause / instanceof / String() of Error subclasses. Array subclasses are a known unfixed finding (own/fuzz-array-subclass) and not generated. */
  // the overriding set is called inside the base constructor (AddEntriesFromIterable), when subclass fields are not yet initialized: field types include undefined, so TS's
  // unsoundness does not turn into an R1 TypeError (which is an allowed result, not a finding).
  builtinsub(G) {
    const { ri, pick } = G;
    const id = G.fresh("B");
    const decls = [`class ${id}M extends Map<string, number> { lg: string[] | undefined = []; override set(k: string, v: number): this { if (this.lg !== undefined) this.lg.push("s" + k); return super.set(k, v + ${ri(5)}); }`,
      `  override get(k: string): number | undefined { const v = super.get(k); return v === undefined ? -1 : v * 2; } override has(k: string): boolean { return super.has(k) || k === "magic"; } }`,
      `class ${id}S extends Set<number> { override add(v: number): this { return super.add(Math.abs(v)); } override delete(v: number): boolean { return super.delete(v) || super.delete(-v); } }`,
      `class ${id}E extends ${pick(["Error", "TypeError", "RangeError"])} { code: number; constructor(m: string, code: number) { super(m${pick(["", ", { cause: code }"])}); this.code = code; } }`,
      `class ${id}E2 extends ${id}E { override name = "${id}E2"; }`];
    const lines = [`  const out: string[] = [];`];
    for (let i = 0; i < 2 + ri(5); i++) {
      switch (ri(6)) {
        case 0: lines.push(`  { const m = new ${id}M([["a", ${ri(9)}], ["b", ${ri(9)}]]); m.set("c", ${ri(9)}); const base: Map<string, number> = m; out.push(String(base.get("a")), String(base.get("z")), String(base.has("magic")), String(m.size), [...m.keys()].join(""), m.lg?.join("") ?? "u"); }`); break;
        case 1: lines.push(`  { const s = new ${id}S([${G.edge()}, -1, 1, ${ri(5)}]); const base: Set<number> = s; base.add(-${ri(4)}); out.push([...s].map(sh).join(","), String(base.delete(-1)), String(s.size)); }`); break;
        case 2: lines.push(`  { const m = new ${id}M(); for (const k of ["x", "y", "x"]) m.set(k, k.length); let t = 0; m.forEach((v, k) => { t += v; out.push(k); }); out.push(String(t), JSON.stringify([...m])); }`); break;
        case 3: lines.push(`  try { throw new ${pick([`${id}E`, `${id}E2`])}("m${i}", ${ri(9)}); } catch (e) { out.push(e instanceof ${id}E ? "E" + e.code + e.name + e.message + String(e.cause) : "no", String(e), String(e instanceof ${id}E2), String(e instanceof Error)); }`); break;
        case 4: lines.push(`  { const es: Error[] = [new ${id}E("a", 1), new ${id}E2("b", 2), new Error("c")]; out.push(es.map((e) => e.name + ":" + e.message).join("|"), Object.keys(es[0]!).join("+")); }`); break;
        default: lines.push(`  { const k = {}; class W extends WeakMap<object, string> {} const w = new W([[k, "v"]]); out.push(String(w.get(k)), String(w.has({}))); }`); break;
      }
    }
    lines.push(`  console.log(\`$NAME \${out.join(",")}\`);`);
    return { decls, lines };
  },
  typed(G) {
    const { ri, pick } = G;
    const T = () => pick(["Int8Array", "Uint8Array", "Uint8ClampedArray", "Int16Array", "Uint16Array", "Int32Array", "Uint32Array", "Float32Array", "Float64Array"]);
    const lines = [`  const out: string[] = [];`];
    const n = 2 + ri(5);
    for (let i = 0; i < n; i++) {
      const t = T();
      switch (ri(7)) {
        case 0: lines.push(`  { const a = new ${t}(4); a[0] = ${G.edge()}; a[1] = ${G.edge()}; a[2] = ${G.edge()}; a[${pick(["3", "4", "-1"])}] = 7; out.push(Array.from(a, sh).join(","), String(a.length)); }`); break;
        case 1: lines.push(`  { const a = new ${t}([${G.edge()}, ${G.edge()}, ${ri(9)}, -0]); const s = a.subarray(${ri(3)}, ${2 + ri(3)}); s[0] = ${G.edge()}; s.fill(${ri(300)}, 1); out.push(Array.from(a, sh).join(","), String(s.length)); }`); break;
        case 2: lines.push(`  { const a = new ${t}([${G.edge()}, NaN, -0, ${ri(9)}, 3]); a.sort(); out.push(Array.from(a, sh).join(","), String(a.indexOf(NaN)), String(a.includes(NaN)), String(a.indexOf(-0))); }`); break;
        case 3: lines.push(`  { const a = new ${t}([1, 2, 3, 4]); const b = a.map((x) => x * ${pick(["200", "-1", "0.5", "1e10"])}); out.push(Array.from(b, sh).join(","), Array.from(a.slice(-2), sh).join(","), Array.from(a.reverse(), sh).join(",")); }`); break;
        case 4: lines.push(`  { const a = new ${t}(6); a.set([${G.edge()}, ${G.edge()}], ${ri(4)}); a.set(new Int8Array([-1, 127]), ${ri(4)}); out.push(Array.from(a, sh).join(","), String(a.reduce((s, x) => s + x, 0))); }`); break;
        case 5: lines.push(`  { const buf = new ArrayBuffer(8); const dv = new DataView(buf); dv.${pick(["setInt32", "setUint32", "setFloat32", "setInt16"])}(${ri(4)}, ${G.edge()}, ${pick(["true", "false"])}); out.push(String(dv.getUint8(${ri(8)})), sh(dv.${pick(["getInt32", "getUint32", "getFloat32", "getUint16"])}(${ri(4)}, ${pick(["true", "false"])})), Array.from(new Uint8Array(buf)).join(".")); }`); break;
        default: lines.push(`  { const f = new Float32Array([${G.edge()}, 0.1, 16777217, 3.4e38, 1e39]); const d = new Float64Array(f); out.push(Array.from(d, sh).join(","), String(Math.fround(0.1) === f[1])); }`); break;
      }
    }
    lines.push(`  console.log(\`$NAME \${out.join(" ")}\`);`);
    return { decls: [], lines };
  },
};
