// Control flow combination family: randomly nested for / while / do / switch / label / try-catch-finally, with break / continue / return / throw passing through finally,
// one copy each in an ordinary function, a generator (yield, with return() / throw() / early break / destructuring driving) and an async function (await, with concurrent interleaving);
// closures capturing loop variables and rewritten lets are pushed in loop bodies and called at the end. All execution paths are logged and compared word for word with Node.
// Termination: loops are all bounded (for counts, while increments in its condition, do increments in its condition), and continue does not skip the count.

/** Generates one function body. mode: fn | gen | async. */
function body(G, mode) {
  const { ri, pick, chance } = G;
  let budget = 14 + ri(16);
  const loops = []; // { v, label, isLoop }
  let tries = 0, inSwitch = 0, scopeVars = ["t", "p"];
  const cond = () => {
    const v = pick(scopeVars);
    return pick([`${v} % ${2 + ri(3)} === ${ri(2)}`, `${v} > ${ri(6)}`, `t < ${ri(30)}`, `(${v} & ${1 + ri(3)}) !== 0`, `log.length % ${2 + ri(3)} === 0`]);
  };
  const tag = () => G.fresh("s");
  function block(depth, ind) {
    const out = [];
    const n = 1 + ri(3);
    for (let i = 0; i < n && budget > 0; i++) {
      const [lines, jumps] = stmt(depth, ind);
      out.push(...lines);
      if (jumps) break;
    }
    return out;
  }
  function jump(ind) {
    const opts = [];
    const lp = loops.filter((l) => l.isLoop);
    if (lp.length || inSwitch) opts.push("break");
    if (lp.length) opts.push("continue");
    if (lp.some((l) => l.label)) opts.push("lbreak", "lcontinue");
    opts.push("return", "throw", "throw");
    switch (pick(opts)) {
      case "break": return `${ind}break;`;
      case "continue": return `${ind}continue;`;
      case "lbreak": return `${ind}break ${pick(lp.filter((l) => l.label)).label};`;
      case "lcontinue": return `${ind}continue ${pick(lp.filter((l) => l.label)).label};`;
      case "return": return `${ind}return ${G.numExpr(scopeVars, 1)};`;
      default: return chance(0.7) ? `${ind}throw new Error("${tag()}");` : `${ind}throw ${pick(["7", `"str"`, "null"])};`;
    }
  }
  /** Returns [lines, whether it ends in a jump]. */
  function stmt(depth, ind) {
    budget--;
    const k = depth <= 0 ? pick(["log", "mut", "log", "jumpif", mode === "gen" ? "yield" : mode === "async" ? "await" : "mut"]) :
      pick(["log", "mut", "if", "for", "for", "while", "do", "try", "try", "try", "jumpif", "jump", "switch", "closure", "forof",
        mode === "gen" ? "yield" : mode === "async" ? "await" : "log", mode === "gen" ? "yield" : mode === "async" ? "await" : "closure"]);
    const I = ind + "  ";
    switch (k) {
      case "log": return [[`${ind}log += "${tag()}";`], false];
      case "mut": return [[`${ind}t = ${pick([`(t * 31 + ${pick(scopeVars)}) | 0`, `t + ${pick(scopeVars)}`, `t - 1`, `(t ^ ${ri(9)}) >>> 0`])};`], false];
      case "jumpif": return [[`${ind}if (${cond()}) {`, jump(I), `${ind}}`], false];
      case "jump": return [[jump(ind)], true];
      case "if": {
        const a = block(depth - 1, I), b = chance(0.5) ? block(depth - 1, I) : null;
        return [[`${ind}if (${cond()}) {`, ...a, ...(b ? [`${ind}} else {`, ...b] : []), `${ind}}`], false];
      }
      case "for": case "while": case "do": {
        const v = G.fresh(k[0]), label = chance(0.4) ? G.fresh("L") : null;
        loops.push({ v, label, isLoop: true }); scopeVars.push(v);
        const inner = block(depth - 1, I);
        loops.pop(); scopeVars = scopeVars.filter((x) => x !== v);
        const lab = label ? `${label}: ` : "";
        const n = 2 + ri(3);
        if (k === "for") return [[`${ind}${lab}for (let ${v} = 0; ${v} < ${n}; ${v}++) {`, ...inner, `${ind}}`], false];
        if (k === "while") return [[`${ind}let ${v} = 0;`, `${ind}${lab}while (${v}++ < ${n}) {`, ...inner, `${ind}}`], false];
        return [[`${ind}let ${v} = 0;`, `${ind}${lab}do {`, ...inner, `${ind}} while (++${v} < ${n});`], false];
      }
      case "forof": {
        const v = G.fresh("o");
        loops.push({ v, label: null, isLoop: true }); scopeVars.push(v);
        const inner = block(depth - 1, I);
        loops.pop(); scopeVars = scopeVars.filter((x) => x !== v);
        const src = pick([`[${ri(5)}, ${ri(5)}, ${ri(5)}]`, `seq(${1 + ri(3)})`, `new Set([${ri(3)}, ${ri(3)} + 3])`]);
        return [[`${ind}for (const ${v} of ${src}) {`, ...inner, `${ind}}`], false];
      }
      case "switch": {
        const v = pick(scopeVars);
        inSwitch++;
        const cases = [];
        const nc = 1 + ri(3);
        for (let c = 0; c < nc; c++) { cases.push(`${I}case ${c}:`, ...block(depth - 1, I + "  ")); if (chance(0.6)) cases.push(`${I}  break;`); }
        if (chance(0.5)) cases.push(`${I}default:`, ...block(depth - 1, I + "  "));
        inSwitch--;
        return [[`${ind}switch (${v} % ${nc + 1}) {`, ...cases, `${ind}}`], false];
      }
      case "try": {
        tries++;
        const a = block(depth - 1, I);
        tries--;
        const form = ri(3); // 0 catch, 1 finally, 2 both
        const e = G.fresh("e");
        const out = [`${ind}try {`, ...a];
        if (form !== 1) out.push(`${ind}} catch (${e}) {`, `${I}log += "c" + tg(${e});`, ...(chance(0.6) ? block(depth - 1, I) : []));
        if (form !== 0) out.push(`${ind}} finally {`, `${I}log += "F";`, ...(chance(0.6) ? block(depth - 1, I) : []));
        out.push(`${ind}}`);
        return [out, false];
      }
      case "closure": {
        const v = pick(scopeVars);
        return [[`${ind}cl.push(() => { log += "k" + ${v} + "." + t; });`], false];
      }
      case "yield": return [[chance(0.5) ? `${ind}yield ${G.numExpr(scopeVars, 1)};` : `${ind}t += (yield t) ?? 0;`], false];
      case "await": {
        const form = ri(5);
        if (form === 0) return [[`${ind}t += await av(${pick(scopeVars)});`], false];
        if (form === 1) return [[`${ind}t += await Promise.resolve(${ri(5)});`], false];
        if (form === 2) return [[`${ind}await null;`, `${ind}log += "${tag()}";`], false];
        if (form === 3) return [[`${ind}t += await rj(${pick(scopeVars)});`], false];
        return [[`${ind}log += await new Promise<string>((res) => { log += "P"; res("${tag()}"); });`], false];
      }
    }
    throw new Error(k);
  }
  return block(3, "    ");
}

const HELPERS = [
  `  let log = "";`, `  const cl: (() => void)[] = [];`,
  `  function* seq(n: number): Generator<number, void, undefined> { try { for (let i = 0; i < n; i++) yield i * 10; } finally { log += "Q"; } }`,
];
const ASYNC_HELPERS = [
  `  async function av(n: number): Promise<number> { log += "a" + n; return n; }`,
  `  async function rj(n: number): Promise<number> { log += "r" + n; if (n % 2 === 0) throw new Error("rj" + n); return n; }`,
];
const TAIL = [`  for (const c of cl) c();`, `  console.log(\`$NAME \${log}\`);`];

export const flowSnippets = {
  /** Ordinary function: called several times, recording exceptions and return values. */
  cf(G) {
    const b = body(G, "fn");
    return { lines: [...HELPERS, `  function g(p: number): number {`, `    let t = p;`, ...b, `    return t;`, `  }`,
      `  for (let i = 0; i < ${2 + G.ri(3)}; i++) {`, `    try { log += "=" + g(i); } catch (e) { log += "!" + tg(e); }`, `  }`, ...TAIL] };
  },
  /** Generator: a randomly chosen way of driving (for-of + break, manual next, return(), throw(), spread, array destructuring). */
  gen(G) {
    const b = body(G, "gen");
    const k = G.ri(3);
    const drive = G.pick([
      [`    for (const v of g(i)) { log += "y" + v; if (v === ${k}) break; }`],
      [`    const it = g(i);`, `    let r = it.next();`, `    let n = 0;`, `    while (!r.done && n++ < 50) { log += "y" + r.value; r = it.next(n); }`, `    log += "r" + r.value;`],
      [`    const it = g(i);`, `    for (let n = 0; n < ${k}; n++) log += "y" + it.next().value;`, `    const rr = it.return(${G.ri(9)});`, `    log += "R" + rr.done + rr.value;`, `    log += "N" + it.next().done;`],
      [`    const it = g(i);`, `    for (let n = 0; n < ${k}; n++) log += "y" + it.next().value;`, `    const rt = it.throw(new Error("x${k}"));`, `    log += "T" + rt.done + rt.value;`, `    log += "N" + it.next().done;`],
      [`    log += "S" + [...g(i)].join(",");`],
      [`    const [a = -2, b = -1] = g(i);`, `    log += "D" + a + "," + b;`],
    ]);
    return { lines: [...HELPERS, `  function* g(p: number): Generator<number, number, number | undefined> {`, `    let t = p;`, ...b, `    return t;`, `  }`,
      `  for (let i = 0; i < ${2 + G.ri(2)}; i++) {`, `    try {`, ...drive.map((l) => "  " + l), `    } catch (e) { log += "!" + tg(e); }`, `  }`, ...TAIL] };
  },
  /** async: sequential awaits, then several started concurrently so logs interleave (microtask order is fixed by the spec). */
  async(G) {
    const b = body(G, "async");
    const n = 2 + G.ri(2);
    const drive = G.chance(0.5)
      ? [`  for (let i = 0; i < ${n}; i++) {`, `    try { log += "=" + await g(i); } catch (e) { log += "!" + tg(e); }`, `  }`]
      : [`  const ps: Promise<string>[] = [];`, `  for (let i = 0; i < ${n}; i++) ps.push(g(i).then((v) => "=" + v, (e: unknown) => "!" + tg(e)));`, `  log += "|";`,
        `  for (const q of ps) log += await q;`];
    return { async: true, lines: [...HELPERS, ...ASYNC_HELPERS, `  async function g(p: number): Promise<number> {`, `    let t = p;`, ...b, `    return t;`, `  }`, ...drive, ...TAIL] };
  },
  /** Closures: nested closures capturing loop variables, catch parameters and lets rewritten later. */
  closures(G) {
    const { ri, pick, chance } = G;
    const lines = [`  let log = "";`, `  const fs: (() => number)[] = [];`, `  let shared = ${ri(5)};`];
    const loop = pick(["for", "forof", "while"]);
    const head = loop === "for" ? `  for (let i = 0; i < ${2 + ri(4)}; i++) {` : loop === "forof" ? `  for (const i of [${ri(4)}, ${ri(4)}, ${ri(4)}]) {` : `  let w = 0;\n  while (w < ${2 + ri(3)}) {\n    const i = w++;`;
    lines.push(head, `    let c = i * ${1 + ri(5)};`);
    if (chance(0.5)) lines.push(`    try { if (i % 2 === ${ri(2)}) throw new Error("c" + i); } catch (e) { const m = tg(e); fs.push(() => m.length + c); }`);
    lines.push(`    const inner = (k: number): (() => number) => {`, `      let d = k + c;`, `      return () => { d += ${pick(["i", "shared", "1"])}; c++; return d * 10 + shared; };`, `    };`,
      `    fs.push(inner(${pick(["i", "shared", "2"])}));`);
    if (chance(0.5)) lines.push(`    fs.push(() => { shared += i; return shared; });`);
    if (chance(0.4)) lines.push(`    if (i === ${ri(3)}) continue;`);
    lines.push(`    c += ${ri(4)};`, `  }`, `  shared = ${ri(9)};`, `  const a: number[] = [];`,
      `  for (const f of fs) a.push(f());`, `  for (let j = fs.length - 1; j >= 0; j--) a.push(fs[j]!());`, `  console.log(\`$NAME \${a.join(",")} \${shared} \${log}\`);`);
    return { lines };
  },
};
