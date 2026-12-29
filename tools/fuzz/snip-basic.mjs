// The original eight snippet families (union narrowing, try/finally, closures, arrays, integer loops, classes, control flow, type lies), kept as they were.
export const basicSnippets = {
  union(G) {
    const { ri, pick, num, smallInt } = G; const str = G.strLit;
    const items = Array.from({ length: 3 + ri(5) }, () => pick([num, str, () => "null", () => pick(["true", "false"])])());
    return { lines: [`  type U = number | string | null | boolean;`, `  const xs: U[] = [${items.join(", ")}];`, `  let acc = 0;`, `  let s = "";`,
      `  let i = 0;`, `  for (const v of xs) {`, `    i++;`,
      `    if (typeof v === "number") acc += v * ${smallInt()};`, `    else if (typeof v === "string") s += v + i;`,
      `    else if (v === null) acc -= ${smallInt()};`, `    else if (v) acc += ${smallInt()};`, `  }`, `  console.log(\`$NAME \${acc} \${s}\`);`] };
  },
  tryfinally(G) {
    const { ri, pick, num, smallInt } = G; const str = G.strLit;
    return { lines: [`  let log = "";`, `  function g(n: number): number {`, `    try {`, `      if (n % ${2 + ri(4)} === 0) throw new Error("e" + n);`, `      log += "t" + n;`,
      `      if (n > ${smallInt()}) return n * 2;`, `      return n;`, `    } catch (e) {`, `      log += "c" + (e as Error).message;`, `      return -n;`, `    } finally {`, `      log += "f";`, `    }`, `  }`,
      `  let sum = 0;`, `  for (let i = 0; i < ${smallInt() + 3}; i++) {`, `    try {`, `      if (i === ${smallInt()}) continue;`, `      sum += g(i);`, `      if (sum > ${smallInt() * 20}) break;`, `    } finally {`, `      log += "|";`, `    }`, `  }`,
      `  console.log(\`$NAME \${sum} \${log}\`);`] };
  },
  closure(G) {
    const { ri, pick, num, smallInt } = G; const str = G.strLit;
    return { lines: [`  const fs: (() => number)[] = [];`, `  for (let i = 0; i < ${smallInt()}; i++) {`, `    let c = i * ${smallInt()};`, `    fs.push(() => { c += i; return c; });`, `  }`,
      `  let t = 0;`, `  for (const f of fs) { t += f(); t += f(); }`,
      `  function mk(): () => number { let n = ${num()}; return () => { n = n + ${smallInt()}; return n; }; }`, `  const m = mk();`, `  m();`, `  console.log(\`$NAME \${t} \${m()}\`);`] };
  },
  arrays(G) {
    const { ri, pick, num, smallInt } = G; const str = G.strLit;
    return { lines: [`  const a: number[] = [${num()}, ${num()}, 3];`, `  for (let i = 0; i < ${smallInt()}; i++) a.push(i % 3 === 0 ? i + 0.5 : i);`, `  a[1] = a[0]! / 4;`,
      `  const b: (number | string)[] = [${num()}, ${num()}];`, `  b.push(${str()});`, `  b[0] = ${str()};`, `  const c: (number | null)[] = [];`, `  c.push(${num()});`, `  c.push(null);`, `  c.push(${num()});`,
      `  let s = 0;`, `  for (const v of b) s += typeof v === "number" ? v : v.length;`, `  for (const v of c) s += v === null ? 1 : v;`, `  for (let i = 0; i < a.length; i++) s += a[i]!;`,
      `  const d = a.map((x) => x * 2).filter((x) => x > ${smallInt()});`, `  console.log(\`$NAME \${s} \${a.length} \${d.length} \${b.join(",")} \${c.pop()} \${a.indexOf(3)}\`);`] };
  },
  intloop(G) {
    const { ri, pick, num, smallInt } = G; const str = G.strLit;
    return { lines: [`  let h = ${pick(["1", "12345", "-7", "2147483647"])} | 0;`, `  let u = 0;`, `  for (let i = 0; i < ${20 + ri(200)}; i++) {`, `    h = (Math.imul(h, 31) + i) | 0;`, `    h ^= h >>> ${1 + ri(9)};`, `    u = (u + h) >>> 0;`, `  }`,
      `  let x = 2147483640;`, `  for (let i = 0; i < 16; i++) x = (x + 1) | 0;`, `  let k = 0;`, `  for (let i = 255; i >= 0; i -= ${smallInt()}) k = (k + (i & 0xff)) & 0xffff;`, `  console.log(\`$NAME \${h} \${u} \${x} \${k} \${h % 7} \${h << 3}\`);`] };
  },
  classes(G) {
    const { ri, pick, num, smallInt } = G; const str = G.strLit;
    return { lines: [`  class Cell { v: number | string | null = ${pick([num, str, () => "null"])()}; n: number = ${smallInt()}; bump(d: number): number { this.n += d; return this.n; } }`,
      `  class Sub extends Cell { override bump(d: number): number { return super.bump(d * 2) + 1; } }`, `  const cs: Cell[] = [new Cell(), new Sub(), new Cell()];`, `  let t = 0;`, `  let tag = "";`,
      `  for (const c of cs) {`, `    t += c.bump(${smallInt()});`, `    const v = c.v;`, `    if (v === null) tag += "n";`, `    else if (typeof v === "string") tag += v.length;`, `    else tag += v;`, `    c.v = c.n > ${smallInt() * 2} ? "big" : c.n;`, `  }`,
      `  console.log(\`$NAME \${t} \${tag} \${cs[1] instanceof Sub} \${cs[0]!.v}\`);`] };
  },
  control(G) {
    const { ri, pick, num, smallInt } = G; const str = G.strLit;
    return { lines: [`  const m = new Map<string, number | string>();`, `  for (let i = 0; i < ${smallInt() + 2}; i++) m.set("k" + (i % ${1 + ri(4)}), i % 2 === 0 ? i : "s" + i);`,
      `  let out = "";`, `  outer: for (let i = 0; i < ${smallInt()}; i++) {`, `    for (let j = 0; j < 4; j++) {`, `      if (j === ${ri(4)}) continue outer;`, `      const e = m.get("k" + j);`,
      `      switch (typeof e) {`, `        case "number": out += e + i; break;`, `        case "string": out += e.length; break;`, `        default: out += "-";`, `      }`, `    }`, `  }`,
      `  function r(): number { try { return 1; } finally { out += "F"; } }`, `  function r2(): number { for (let i = 0; i < 3; i++) { try { if (i === ${ri(3)}) return i; } finally { out += i; } } return -1; }`,
      `  console.log(\`$NAME \${out} \${m.size} \${r()} \${r2()}\`);`] };
  },
  lie(G) {
    const { ri, pick, num, smallInt } = G; const str = G.strLit;
    const srcs = [["number", num()], ["string", str()], ["boolean", "true"], ["null", "null"], ["number[]", "[1, 2]"], ["string[]", '["a"]']];
    const cls = (t) => (t.endsWith("[]") ? "array" : t);
    const lines = [];
    for (let i = 1 + ri(3); i > 0; i--) {
      const [actual, lit] = pick(srcs);
      const [target] = pick(srcs.filter((k) => k[0] !== "null"));
      const use = { number: "n + 1", string: "n.length", boolean: "n ? 1 : 0" }[target] ?? "n.length";
      const how = `const n: ${target} = ${ri(2) === 0 ? "v" : "[v][0]"} as unknown as ${target};`;
      const lie = cls(actual) !== cls(target);
      lines.push(`  try {`, `    const v: unknown = ${lit};`, lie ? `    ${how} //@node: const n: ${target} = ((): never => { throw new TypeError("lie"); })();` : `    ${how}`,
        `    out += " ok" + (${use});`, `  } catch (e) {`, `    out += e instanceof TypeError ? " TE" : " other";`, `  }`);
    }
    return { lines: [`  let out = "";`, ...lines, `  console.log(\`$NAME\${out}\`);`] };
  },
};
