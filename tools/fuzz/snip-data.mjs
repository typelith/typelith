// Data family: array representation switching mid-loop (8B doubles ↔ boxed), holes, length writes; strings (concatenation chains, templates, ToPrimitive objects,
// mixed ASCII / UTF-8 / UTF-16 and surrogate pair boundaries); Map / Set add and delete during iteration; integer narrowing boundaries (2^31, -0, NaN, shift counts).
// Dense array contract: no holes are created (no index writes past length, length only shrinks; a RangeError on growth is a registered deviation, not a finding).

const VAL = (G) => G.pick([() => G.edge(), () => G.strLit(), () => "undefined", () => "null", () => "true", () => String(G.ri(9)), () => `${G.ri(9)}.25`])();

export const dataSnippets = {
  /** Mixed arrays: random operation sequences + element type changes mid-loop; prints the shape at each step. */
  mixarr(G) {
    const { ri, pick, chance } = G;
    const lines = [`  const a: (number | string | boolean | null | undefined)[] = [${Array.from({ length: ri(5) }, () => VAL(G)).join(", ")}];`,
      `  let log = "";`, `  const show = (): string => a.length + ":" + a.map((x) => typeof x === "number" ? sh(x) : String(x)).join("|");`];
    const n = 3 + ri(8);
    for (let i = 0; i < n; i++) {
      switch (ri(16)) {
        case 0: lines.push(`  a.push(${VAL(G)});`); break;
        case 1: lines.push(`  a[${ri(8)} % (a.length + 1)] = ${VAL(G)};`); break;
        case 2: lines.push(`  a.length = Math.min(a.length, ${ri(7)});`); break;
        case 3: lines.push(`  log += "p" + String(a.pop());`); break;
        case 4: lines.push(`  log += "s" + String(a.shift());`); break;
        case 5: lines.push(`  a.unshift(${VAL(G)}, ${VAL(G)});`); break;
        case 6: lines.push(`  log += "x" + a.splice(${ri(4) - 1}, ${ri(3)}, ${VAL(G)}).length;`); break;
        case 7: lines.push(`  a.reverse();`); break;
        case 8: lines.push(`  a.sort((x, y) => String(x) < String(y) ? -1 : String(x) > String(y) ? 1 : 0);`); break;
        case 9: lines.push(`  log += "i" + a.indexOf(${VAL(G)}) + a.includes(${VAL(G)}) + a.lastIndexOf(${VAL(G)});`); break;
        case 10: lines.push(`  a.fill(${VAL(G)}, ${ri(3)}, ${ri(5)});`); break;
        case 11: lines.push(`  for (let i = 0; i < a.length; i++) {`, `    const x = a[i];`,
          `    if (typeof x === "number") a[i] = x * ${pick(["2", "0.5", "-1", "0"])} + ${pick(["0", "0.5", "1"])};`,
          `    else if (x === undefined) a[i] = i;`, `    else if (typeof x === "string") a[i] = x.length;`,
          `    if (i === ${ri(4)}) a[${ri(5)} % (a.length + 1)] = ${VAL(G)};`, `  }`); break;
        case 12: lines.push(`  { let cnt = 0; for (const x of a) { log += typeof x === "number" ? "n" : typeof x; if (cnt++ < ${ri(3)}) a.push(cnt); } }`); break;
        case 13: lines.push(`  log += "c" + a.concat([${VAL(G)}], a.slice(${ri(3) - 1})).length + a.slice(${ri(4)}, ${ri(6)}).join("/");`); break;
        case 14: lines.push(`  log += "f" + a.findIndex((x) => Object.is(x, ${VAL(G)})) + a.filter((x) => typeof x === "number").length + a.some((x) => x === null);`); break;
        default: lines.push(`  log += "k" + (${ri(6)} in a) + a.at(${ri(5) - 2});`); break;
      }
      if (chance(0.5)) lines.push(`  log += "#" + show();`);
    }
    lines.push(`  console.log(\`$NAME \${show()} \${log}\`);`);
    return { lines };
  },
  /** number[]: double representation, a non-number written midway through a covariant alias (read back only through the wide alias), -0 / NaN search semantics, numeric sort. */
  numarr(G) {
    const { ri, pick, chance } = G;
    const lines = [`  const a: number[] = [${Array.from({ length: 1 + ri(5) }, () => G.edge()).join(", ")}];`, `  let log = "";`];
    const n = 3 + ri(7);
    for (let i = 0; i < n; i++) {
      switch (ri(11)) {
        case 0: lines.push(`  for (let i = 0; i < ${ri(6)}; i++) a.push(i % ${1 + ri(3)} === 0 ? i + 0.5 : i | 0);`); break;
        case 1: lines.push(`  a[${ri(4)} % (a.length + 1)] = ${G.numExpr(["a.length"], 2)};`); break;
        case 2: lines.push(`  a.length = Math.min(a.length, ${ri(4)});`); break;
        case 3: lines.push(`  a.sort((x, y) => (Number(x !== x) - Number(y !== y)) || (x < y ? -1 : x > y ? 1 : 0));`); break; // NaN x - y is inconsistent: the sort result is implementation defined
        case 4: lines.push(`  log += "i" + a.indexOf(${pick(["NaN", "-0", "0", "2147483648", "0.5"])}) + a.includes(${pick(["NaN", "-0", "0", "1"])});`); break;
        case 5: lines.push(`  log += "r" + sh(a.reduce((s, x) => s + x, ${pick(["0", "-0", "0.5"])}));`); break;
        case 6: lines.push(`  { const m = a.map((x, j) => (x * j) | 0); log += "m" + m.join(","); }`); break;
        case 7: lines.push(`  for (let i = 0; i < a.length; i++) a[i] = ${pick(["a[i]! * 2", "a[i]! | 0", "-a[i]!", "a[i]! / 3", "Math.round(a[i]!)"])};`); break;
        case 8: lines.push(`  { const w: (number | string)[] = a;`, `    w.push(${pick([`"s"`, "1.5", `"7"`])});`, `    log += "w" + w.map((x) => typeof x).join("") + a.length + a.join(";"); w.pop(); }`); break;
        case 9: lines.push(`  log += "e" + a.every((x) => x === x) + a.find((x) => x > ${ri(3)});`); break;
        default: lines.push(`  log += "z" + a.map((x) => Object.is(x, -0) ? "m" : x !== x ? "N" : "v").join("");`); break;
      }
      if (chance(0.4)) lines.push(`  log += "#" + a.map(sh).join(",");`);
    }
    lines.push(`  console.log(\`$NAME \${a.length} \${a.map(sh).join(",")} \${log}\`);`);
    return { lines };
  },
  /** Strings: concatenation chains (including ropes grown in loops), templates, ToPrimitive (order of valueOf / toString calls), Unicode boundary methods. */
  strings(G) {
    const { ri, pick } = G;
    const decls = [`class Prim$ID { v: number; log: string[]; constructor(v: number, log: string[]) { this.v = v; this.log = log; } toString(): string { this.log.push("S" + this.v); return "P" + this.v; } valueOf(): number { this.log.push("V" + this.v); return this.v * 2; } }`];
    const id = G.fresh("");
    const s = () => pick([G.strLit, () => "s", () => "u", () => `String(${G.edge()})`, () => `\`<\${p}>\``, () => `("" + p)`, () => `String(q)`, () => `[p, q, ${G.edge()}].join("~")`,
      () => `\`\${${G.edge()}}|\${q}|\${[1, ${G.edge()}]}\``])();
    const m = () => pick([`.slice(${ri(7) - 3}, ${ri(7) - 2})`, `.substring(${ri(5)}, ${ri(5)})`, `.padStart(${ri(9)}, ${G.strLit()})`, `.padEnd(${ri(6)}, "ab")`, `.repeat(${ri(3)})`,
      `.toUpperCase()`, `.toLowerCase()`, `.trim()`, `.replace(${G.strLit()}, "R")`, `.replaceAll("a", "AA")`, `.concat(${G.strLit()}, String(${G.edge()}))`, `.split("").reverse().join("")`,
      `.split(${pick(['""', '","', '"a"', '"é"'])}).join("+")`, `.at(${ri(5) - 2}) ?? "U"`, `.charAt(${ri(4)})`]);
    const lines = [`  const lg: string[] = [];`, `  const p = new Prim${id}(${ri(5)}, lg);`, `  const q = new Prim${id}(${G.edge()}, lg);`, `  let s: string = ${G.strLit()} + p;`, `  let u: string = \`\${q}\` + ${G.strLit()};`, `  const out: string[] = [];`];
    const n = 3 + ri(7);
    for (let i = 0; i < n; i++) {
      switch (ri(9)) {
        case 0: lines.push(`  for (let i = 0; i < ${ri(5)}; i++) s = s + ${s()} + i;`); break;
        case 1: lines.push(`  u = (${s()})${m()};`); break;
        case 2: lines.push(`  s = s${m()}${m()};`); break;
        case 3: lines.push(`  out.push(String(s.length), String(s.charCodeAt(${ri(6)})), String(s.codePointAt(${ri(6)}) ?? -1), String(s.indexOf(${G.strLit()})), String(s.lastIndexOf(u)));`); break;
        case 4: lines.push(`  out.push(String(s < u), String(s === u), String(s.includes(u.slice(0, ${ri(3)}))), String(s.startsWith(${G.strLit()})), String(s.endsWith(${G.strLit()})));`); break;
        case 5: lines.push(`  out.push(String([...s].length), String.fromCharCode(${ri(70000)}, ${pick(["55357", "56832", "97"])}), String.fromCodePoint(${pick(["128512", "233", "65", "66000"])}));`); break;
        case 6: lines.push(`  out.push(\`\${p}\` + p + \`\${q}-\${${G.edge()}}\`);`); break;
        case 7: lines.push(`  { let acc = ""; for (let i = 0; i < ${ri(40)}; i++) acc += i % 3 === 0 ? "é" : i; out.push(acc.length + ":" + acc.slice(-4) + acc.charCodeAt(${ri(10)})); }`); break;
        default: lines.push(`  out.push(s + u, (s + u).length + "", JSON.stringify(s.slice(0, ${ri(5)})));`); break;
      }
    }
    lines.push(`  console.log(\`$NAME \${JSON.stringify(s)} \${JSON.stringify(u)} \${JSON.stringify(out)} \${lg.join("")}\`);`);
    return { lines: lines.map((l) => l.replaceAll("$ID", id)), decls: decls.map((l) => l.replaceAll("$ID", id)) };
  },
  /** Map / Set: delete, add (bounded) and delete-then-re-add (moves to the end) during iteration; -0 / NaN / object key normalization. */
  mapset(G) {
    const { ri, pick } = G;
    const key = () => pick(["-0", "0", "NaN", "1", '"1"', '"a"', '"b"', "2.5", "ko", "ko2", "true"]);
    const lines = [`  let log = "";`, `  const ko = { k: 1 };`, `  const ko2 = { k: 2 };`, `  const m = new Map<number | string | boolean | { k: number }, number>();`, `  const st = new Set<number | string | boolean | { k: number }>();`,
      `  const ks = (x: number | string | boolean | { k: number }): string => typeof x === "object" ? "o" + x.k : typeof x === "number" ? sh(x) : typeof x + x;`];
    for (let i = 0; i < 2 + ri(5); i++) lines.push(`  m.set(${key()}, ${ri(9)});`, `  st.add(${key()});`);
    const n = 2 + ri(5);
    for (let i = 0; i < n; i++) {
      switch (ri(8)) {
        case 0: lines.push(`  { let added = 0; for (const [k, v] of m) { log += ks(k) + "=" + v + ";"; if (v % 2 === ${ri(2)}) m.delete(${key()}); if (added++ < ${ri(4)}) m.set(${pick(["v + 10", "ks(k) + v"])}, v + 1); } }`); break;
        case 1: lines.push(`  { let n = 0; for (const x of st) { log += ks(x) + ","; if (n++ < ${2 + ri(3)}) { st.delete(x); st.add(x); } } }`); break;
        case 2: lines.push(`  m.forEach((v, k) => { log += ks(k) + v; if (v > ${ri(6)}) m.delete(k); });`); break;
        case 3: lines.push(`  log += "h" + m.has(${key()}) + st.has(${key()}) + m.get(${key()}) + m.size + st.size;`); break;
        case 4: lines.push(`  log += "K" + [...m.keys()].map(ks).join("") + [...st].map(ks).join("") + [...m.values()].join("");`); break;
        case 5: lines.push(`  log += "d" + m.delete(${key()}) + st.delete(${key()});`); break;
        case 6: lines.push(`  { const it = m.entries(); const a = it.next(); m.clear(); m.set(${key()}, 5); const b = it.next(); log += "E" + (a.done ? "x" : ks(a.value[0])) + (b.done ? "x" : ks(b.value[0])); }`); break;
        default: lines.push(`  { let n = 0; st.forEach((x) => { if (n++ < 6) { log += ks(x); if (n === ${ri(4)}) st.add(n * 100); } }); }`); break;
      }
    }
    lines.push(`  console.log(\`$NAME \${m.size} \${st.size} \${[...m].map(([k, v]) => ks(k) + v).join(",")} \${log}\`);`);
    return { lines };
  },
  /** Integer narrowing boundaries: counters past 2^31, doubling multiplication overflow, -0 / NaN through bit operations, the sign of remainder. */
  ints(G) {
    const { ri, pick } = G;
    const vars = ["x", "y", "i"];
    const lines = [`  const out: string[] = [];`, `  let x = ${G.edge()};`, `  let y = ${G.edge()};`];
    const n = 3 + ri(6);
    for (let k = 0; k < n; k++) {
      switch (ri(8)) {
        case 0: { const [a, b] = pick([["2147483640", "2147483650"], ["-2147483650", "-2147483640"], ["4294967290", "4294967300"], ["0x7ffffff0", "2147483648"], ["2147483646", "0x80000001"]]);
          lines.push(`  for (let i = ${a}; i ${pick(["<", "<="])} ${b}; i += ${1 + ri(3)}) out.push(sh(i | 0) + "/" + sh(i >>> 0) + "/" + sh(i));`); break; }
        case 1: lines.push(`  { let c = 0; for (let i = ${pick(["1", "3", "-1", "0.5"])}; Math.abs(i) < ${pick(["1e10", "4294967296", "3e9"])} && c < 40; i *= ${pick(["2", "-2", "3"])}) { c++; x = (x + i) % ${pick(["1000003", "2147483647", "7"])}; } out.push(sh(x) + "c" + c); }`); break;
        case 2: lines.push(`  { let i = ${pick(["2147483645", "-2147483646", "0"])}; let s = 0; while (s++ < 6) { i ${pick(["++", "--", "+= 0.5", "-= 1"])}; out.push(sh(i) + ":" + sh(i | 0)); } }`); break;
        case 3: lines.push(`  out.push(${Array.from({ length: 2 + ri(4) }, () => `sh(${G.numExpr(vars.slice(0, 2), 3)})`).join(", ")});`); break;
        case 4: lines.push(`  x = ${G.numExpr(vars.slice(0, 2), 2)};`, `  y = ${G.numExpr(vars.slice(0, 2), 2)};`); break;
        case 5: lines.push(`  out.push(sh(x % y), sh(-x % y), sh(x - x), sh(-(x - x)), sh(1 / (x | 0)), sh(Math.round(x / ${pick(["2", "-4", "0.5"])})), String(x !== x), String(Math.max(x, y) === Math.min(x, y)));`); break;
        case 6: lines.push(`  { let h = x | 0; for (let i = 0; i < ${8 + ri(40)}; i++) { h = ${pick(["(h * 33) | 0", "(h + 0x7fffffff) | 0", "Math.imul(h, 65599) ^ i", "(h << 5) - h + i", "h * 2 % 4294967296"])}; } out.push(sh(h)); }`); break;
        default: lines.push(`  { const a = new Int32Array(2); a[0] = x; a[1] = y; const u = new Uint8Array(2); u[0] = x; u[1] = ${G.edge()}; out.push(sh(a[0]!), sh(a[1]!), sh(u[0]!), sh(u[1]!)); }`); break;
      }
    }
    lines.push(`  console.log(\`$NAME \${out.join(" ")} \${sh(x)} \${sh(y)}\`);`);
    return { lines };
  },
};
