// Family for recently changed areas: try/catch + out-of-bounds index reads in async functions, generator delegation and driving,
// getter / setter / this methods of object literals in closures, reads and writes of @reflect members through Reflect.get / set / has.
// Out-of-bounds reads only use `.k` of object elements (reading a property of undefined throws TypeError in both lith and Node), with no `!` lie on numeric elements.

export const recentSnippets = {
  /** async + try/catch/finally + out-of-bounds index reads (including -1, 1.5, the length); driven sequentially and concurrently. */
  asyncidx(G) {
    const { ri, pick, chance } = G;
    const nobj = 1 + ri(3);
    const lines = [
      `  let log = "";`,
      `  const arr: number[] = [${Array.from({ length: 1 + ri(3) }, () => G.edge()).join(", ")}];`,
      `  const objs: { k: number }[] = [${Array.from({ length: nobj }, () => `{ k: ${ri(9)} }`).join(", ")}];`,
      `  const strs: string[] = [${Array.from({ length: 1 + ri(2) }, () => G.strLit()).join(", ")}];`,
      `  async function a(i: number): Promise<string> {`,
      `    try {`,
      `      ${pick(["await null;", "log += \"s\";", "await Promise.resolve(i);"])}`,
      `      const n = arr[i];`,
      `      const s = strs[i];`,
      `      log += "n" + (n === undefined ? "u" : sh(n)) + (s === undefined ? "u" : s.length);`,
      `      ${pick(["const o = objs[i]!; log += o.k;", "const o = objs[i]; if (o === undefined) throw new RangeError(\"oob\" + i); log += o.k;"])}`,
      `      ${chance(0.5) ? "await null;" : ""}`,
      `      return "ok" + i;`,
      `    } catch (e) {`,
      `      ${pick(["await null;", ""])}`,
      `      return "c:" + tg(e) + (arr[i] === undefined ? "U" : "D");`,
      `    } finally {`,
      `      log += "F" + i;`,
      `    }`,
      `  }`,
      `  async function b(i: number): Promise<number> {`,
      `    for (let j = 0; j < 2; j++) {`,
      `      try { await null; return objs[i + j]!.k + (strs[j]?.length ?? -1); } catch (e) { log += "b" + tg(e); if (j === 1) return -1; }`,
      `    }`,
      `    return -2;`,
      `  }`,
      `  const idx = [-1, 0, 1, ${nobj - 1}, ${nobj}, ${nobj + 1}, 1.5, 2147483648];`,
      `  const out: string[] = [];`,
      `  for (const i of idx) { out.push(await a(i), String(await b(i))); }`,
      `  const rs = await Promise.all(idx.map((i) => a(i)));`,
      `  out.push(rs.join("|"));`,
      `  console.log(\`$NAME \${out.join(",")} \${log}\`);`,
    ];
    return { async: true, lines };
  },

  /** Generators: yield* delegation (return value and finally order), manual next(v) / return() / throw(), spread, early break of for-of, *[Symbol.iterator] in classes. */
  gens(G) {
    const { ri, pick, chance } = G;
    const n = 1 + ri(4), id = G.fresh("Q");
    const decls = [
      `class ${id} {`,
      `  n: number;`,
      `  constructor(n: number) { this.n = n; }`,
      `  *[Symbol.iterator](): Generator<number, void, undefined> { for (let i = 0; i < this.n; i++) yield i * ${1 + ri(3)}; }`,
      `  *pairs(): Generator<[number, string], void, undefined> { let k = 0; for (const x of this) yield [x, "p" + k++]; }`,
      `}`,
    ];
    const lines = [
      `  let log = "";`,
      `  function* inner(n: number): Generator<number, string, number | undefined> {`,
      `    let s = 0;`,
      `    try { for (let i = 0; i < n; i++) { const r = yield i; s += r ?? 0; log += "i" + i; } return "in" + s; } finally { log += "IF"; }`,
      `  }`,
      `  function* outer(n: number): Generator<number, string, number | undefined> {`,
      `    try { const r = yield* inner(n); log += r; ${chance(0.5) ? "const q = yield 100; log += \"q\" + q;" : ""} return "out"; } catch (e) { log += "oc" + tg(e); yield -1; return "caught"; } finally { log += "OF"; }`,
      `  }`,
      `  const out: string[] = [];`,
      `  { const it = outer(${n}); let r = it.next(); let guard = 0; while (!r.done && guard++ < 20) { out.push(String(r.value)); r = it.next(guard); } out.push(String(r.value)); }`,
      `  { const it = outer(${n + 1}); it.next(); it.next(5); out.push(JSON.stringify(it.${pick(["return(\"R\")", "throw(new Error(\"T\"))"])})); out.push(JSON.stringify(it.next())); }`,
      `  { const it = outer(${n}); out.push(JSON.stringify(it.return("R0"))); }`,
      `  out.push([...outer(${n})].join("+"));`,
      `  for (const v of outer(${n + 2})) { out.push("v" + v); if (v === ${ri(3)}) break; }`,
      `  { const q = new ${id}(${n + 1}); out.push([...q].join(","), Array.from(q.pairs(), (p) => p[1] + p[0]).join(","));`,
      `    const [h, ...t] = q; out.push(String(h) + ":" + t.length); }`,
      `  console.log(\`$NAME \${out.join(" ")} \${log}\`);`,
    ];
    return { decls, lines };
  },

  /** Object literals in closures: getter / setter / this methods read and write a captured let, methods open arrows using this, objects passed between closures. */
  closureobj(G) {
    const { ri, pick, chance } = G;
    const lines = [
      `  let log = "";`,
      `  function mk(n: number) {`,
      `    let c = n;`,
      `    const o = {`,
      `      v: n,`,
      `      get dbl(): number { log += "g"; return this.v * 2 + c; },`,
      `      set dbl(x: number) { log += "s"; this.v = x; c++; },`,
      `      bump(d: number): number { this.v += d; c += ${1 + ri(3)}; return this.v; },`,
      `      later(): () => number { return () => this.v + c; },`,
      `      mapped(): number[] { return [1, 2, 3].map((x) => x * ${1 + ri(3)} + this.v); },`,
      `      nested: { w: ${ri(9)}, get tw(): number { return this.w + c; } },`,
      `    };`,
      `    return o;`,
      `  }`,
      `  const a = mk(${ri(9)}), b = mk(${ri(9)});`,
      `  const fs: (() => number)[] = [];`,
      `  for (let i = 0; i < ${2 + ri(3)}; i++) { const o = i % 2 === 0 ? a : b; fs.push(() => o.bump(i)); fs.push(o.later()); }`,
      `  const out: string[] = [];`,
      `  for (const f of fs) out.push(String(f()));`,
      `  a.dbl = ${pick(["7", "a.v + 1", "b.dbl"])}; out.push(String(a.dbl), String(b.dbl), String(a.nested.tw), String(b.nested.tw), a.mapped().join(","));`,
      `  ${chance(0.5) ? "a.nested.w += 2; out.push(String(a.nested.tw));" : "out.push(String(a.later()()), String(b.later()()));"}`,
      `  const cl = (() => { let z = 0; return { inc(): number { return ++z; }, get z(): number { return z; }, twice(): number { this.inc(); return this.inc() + this.z; } }; })();`,
      `  out.push(String(cl.twice()), String(cl.z), String(cl.inc()));`,
      `  console.log(\`$NAME \${out.join(",")} \${log}\`);`,
    ];
    return { lines };
  },

  /** @reflect members through Reflect.get / set / has with computed keys: fields, accessors, methods, static members; missing keys and apply. The Node side drops decorators and imports. */
  reflectget(G) {
    const { ri, pick, chance } = G;
    const id = G.fresh("RF"), dec = `${id}d`;
    const nodeOnly = (s) => `${s} //@node: ${s.replace(`@${dec} `, "")}`;
    const decls = [
      `import { reflect as ${dec} } from "lith:reflect"; //@node: `,
      `class ${id} {`,
      nodeOnly(`  @${dec} x = ${ri(9)};`),
      nodeOnly(`  @${dec} s = ${G.strLit()};`),
      nodeOnly(`  @${dec} n: number | string = ${ri(9)};`),
      nodeOnly(`  @${dec} get dbl(): number { return this.x * 2; }`),
      nodeOnly(`  @${dec} set dbl(v: number) { this.x = v / 2; }`),
      nodeOnly(`  @${dec} add(a: number, b: number): number { return a + b + this.x; }`),
      nodeOnly(`  @${dec} static cnt = ${ri(4)};`),
      nodeOnly(`  @${dec} static make(a: number): ${id} { ${id}.cnt++; const r = new ${id}(); r.x = a; return r; }`),
      `}`,
      `class ${id}_s extends ${id} {`,
      nodeOnly(`  @${dec} z = ${ri(9)};`),
      nodeOnly(`  override get dbl(): number { return super.dbl + this.z; }`),
      nodeOnly(`  override set dbl(v: number) { super.dbl = v; this.z++; }`),
      `}`,
    ];
    const lines = [
      `  const keys = ["x", "s", "n", "dbl", "add", "z", "nope"];`,
      `  const out: string[] = [];`,
      `  const t = (label: string, f: () => unknown): void => { try { out.push(label + "=" + JSON.stringify(f())); } catch (e) { out.push(label + " threw " + tg(e)); } };`,
      `  const objs: ${id}[] = [new ${id}(), new ${id}_s()];`,
      `  for (const o of objs) {`,
      `    for (const k of keys) { t("g" + k, () => typeof Reflect.get<unknown>(o, k)); t("h" + k, () => Reflect.has(o, k)); }`,
      `    t("gx", () => Reflect.get<number>(o, keys[0]!));`,
      `    t("gs", () => Reflect.get<string>(o, keys[1]!));`,
      `    t("sx", () => [Reflect.set(o, keys[0]!, ${pick(["3", "-0", "0.5", "2147483648"])}), o.x, o.dbl]);`,
      `    t("sdbl", () => [Reflect.set(o, keys[3]!, ${ri(9)}), o.x, o.dbl]);`,
      `    t("sn", () => [Reflect.set(o, keys[2]!, ${pick(["\"str\"", "7"])}), typeof o.n]);`,
      `    t("gdbl", () => Reflect.get<number>(o, keys[3]!));`,
      `    t("apply", () => Reflect.apply<number>(Reflect.get<unknown>(o, keys[4]!), o, [${ri(5)}, ${ri(5)}]));`,
      // Reflect.set cannot add a new key to a class instance (the @deviation #28 of dev-reflect.ts), so set is not used on missing keys
      `  }`,
      `  const C: unknown = ${id};`,
      `  t("sc", () => [Reflect.get<number>(C, "cnt"), Reflect.set(C, "cnt", ${ri(9)}), ${id}.cnt]);`,
      `  t("smake", () => { const r = Reflect.apply<${id}>(Reflect.get<unknown>(C, "make"), C, [${ri(9)}]); return [r.x, ${id}.cnt]; });`,
      `  console.log(\`$NAME \${out.join(" ")}\`);`,
    ];
    return { decls, lines };
  },

  /** Worker (a fixed w.ts, see WORKER_* in fuzz-mir.mjs): request / response round trips, workerData modes, close() exiting naturally (exit code 0), terminate() (exit code 1), quick self exit.
   *  Only request-response (awaiting one message per step), never relying on cross-thread message interleaving; no uncaught exceptions or process.exit (registered deviations). */
  workerexit(G) {
    const { ri, pick, chance } = G;
    const mode = pick(["echo", "echo", "quick"]);
    const ops = [];
    for (let i = 0; i < 1 + ri(4); i++) ops.push(pick([
      `["echo", ${pick([G.edge(), G.strLit(), "null", `[1, "a", null]`, `{ a: ${ri(9)}, b: ${G.strLit()} }`])}]`,
      `["sum", [${Array.from({ length: ri(4) }, () => ri(100)).join(", ")}]]`,
      `["obj", { a: ${ri(9)}, b: ${G.strLit()} }]`, `["tid"]`]));
    const end = pick(["close", "terminate", "close"]);
    const lines = [
      `  const out: string[] = [];`,
      `  const w = new Worker(new URL("./w.ts", import.meta.url), { workerData: { mode: "${mode}", tag: ${G.strLit()} } });`,
      `  const q: unknown[] = [];`,
      `  let waiter: ((v: unknown) => void) | null = null;`,
      `  w.on("message", (m: unknown) => { if (waiter !== null) { const f = waiter; waiter = null; f(m); } else q.push(m); });`,
      `  const exited = new Promise<number>((res) => { w.on("exit", (c: unknown) => res(c as number)); });`,
      `  const recv = (): Promise<unknown> => q.length > 0 ? Promise.resolve(q.shift()) : new Promise<unknown>((r) => { waiter = r; });`,
      `  out.push(JSON.stringify(await recv()));`,
    ];
    if (mode === "quick") lines.push(`  out.push("exit" + (await exited));`);
    else {
      for (const op of ops) lines.push(`  w.postMessage(${op}); out.push(JSON.stringify(await recv()));`);
      if (end === "close") lines.push(`  w.postMessage(["close"]); out.push(JSON.stringify(await recv()), "exit" + (await exited));`);
      else lines.push(`  out.push("term" + (await w.terminate()), "exit" + (await exited));`);
    }
    lines.push(`  console.log(\`$NAME \${out.join(" ")}\`);`);
    const decls = [`import { Worker } from "lith:worker"; //@node: import { Worker } from "node:worker_threads";`];
    return { decls, lines, async: true };
  },
};
