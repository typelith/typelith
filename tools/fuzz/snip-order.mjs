// Evaluation order family: the left side of compound assignment evaluated first (f changes o.x in o.x += f()), increments in indexes, chained assignment, argument order, short-circuit chains;
// throws during construction (field initializers, before / after super(), base constructors) with half-built objects invisible; strings iterated by code points; optional catch binding.

export const orderSnippets = {
  evalorder(G) {
    const { ri, pick } = G;
    const lines = [`  let log = "";`, `  const o = { x: ${ri(5)}, y: ${G.edge()} };`, `  const a: [number, number, number, number] = [${ri(5)}, ${ri(5)}, ${ri(5)}, ${ri(5)}];`, `  let i = 0;`,
      `  function f(t: string, v: number): number { log += t; o.x = o.x * 2 + 1; a[0] = a[0] + 10; i++; return v; }`, `  const k = (t: string, n: number): number => { log += t; return n; };`,
      `  const idx4 = (n: number): 0 | 1 | 2 | 3 => { const r = n % 4; return r === 0 ? 0 : r === 1 ? 1 : r === 2 ? 2 : 3; };`,
      `  const k4 = (t: string, n: number): 0 | 1 | 2 | 3 => { log += t; return idx4(n); };`];
    const n = 3 + ri(7);
    for (let j = 0; j < n; j++) {
      switch (ri(11)) {
        case 0: lines.push(`  o.x ${pick(["+=", "-=", "*=", "|=", "**="])} f("a", ${ri(4)});`); break;
        case 1: lines.push(`  a[k4("i", i)] ${pick(["+=", "-=", "<<=", "%="])} f("b", ${1 + ri(3)});`); break;
        case 2: lines.push(`  a[idx4(i++)] = i++;`); break;
        case 3: lines.push(`  { let p = 0, q = 0; p = q = a[k4("c", 1)] = f("d", ${ri(9)}); log += p + "," + q; }`); break;
        case 4: lines.push(`  log += String(Math.max(k("m", o.x), f("n", ${ri(9)}), k("p", o.x)));`); break;
        case 5: lines.push(`  log += String(k("s1", 0) || k("s2", ${ri(2)}) && k("s3", 2) || k("s4", 3));`); break;
        case 6: lines.push(`  log += String((k("t", 1), k("u", 2)) + (k("v", 3) ?? k("w", 4)));`); break;
        case 7: lines.push(`  log += String(o.x++ + ++o.x + a[1]-- - --a[2] + i++ + ++i);`); break;
        case 8: lines.push(`  { const b: (number | null | undefined)[] = [null, ${ri(3)}, undefined]; b[k("q", ${ri(3)})] ??= f("r", 7); b[1] ||= f("x", 8); b[2] &&= f("y", 9); log += b.join("/"); }`); break;
        case 9: lines.push(`  log += [k("e0", 0), ...[k("e1", 1), k("e2", 2)], f("e3", 3)].join("");`); break;
        default: lines.push(`  log += \`\${k("g0", 1)}\${f("g1", 2)}\${o.x}\${\`\${k("g2", 3)}\${i}\`}\`;`); break;
      }
    }
    lines.push(`  console.log(\`$NAME \${log} \${o.x} \${sh(o.y)} \${a.join(",")} \${i}\`);`);
    return { lines };
  },
  ctorthrow(G) {
    const { ri, pick } = G;
    const id = G.fresh("K");
    const at = ri(5); // at which step to throw
    const decls = [`class ${id}B { static lg: string[] = []; b = ${id}B.st("fb", ${at === 0}); constructor(public0: number) { ${id}B.lg.push("cb" + public0); if (${at === 1 ? "public0 > 1" : "false"}) throw new Error("cb"); } static st(t: string, boom: boolean): number { ${id}B.lg.push(t); if (boom) throw new Error(t); return 1; } }`,
      `class ${id}D extends ${id}B { d = ${id}B.st("fd", ${at === 2}); e: number; constructor(n: number) { ${id}B.lg.push("pre"); ${at === 3 ? `if (n === 2) throw new Error("pre");` : ""} super(n); this.e = n * 2; ${at === 4 ? `if (n === 3) throw new Error("post");` : ""} ${id}B.lg.push("post" + this.d); } }`];
    const lines = [`  const ok: ${id}B[] = [];`, `  for (let n = 0; n < ${3 + ri(3)}; n++) {`, `    try { ok.push(new ${pick([`${id}D`, `${id}B`, `${id}D`])}(n)); } catch (e) { ${id}B.lg.push("!" + tg(e)); }`, `  }`,
      `  try { throw new Error("x"); } catch { ${id}B.lg.push("anon"); }`,
      `  let cps = "";`, `  for (const ch of ${pick(['"a😀b"', '"\\ud83d\\ude00\\ud83d"', '"héllo"', '""'])}) cps += ch.length + ":" + (ch.codePointAt(0) ?? -1) + ";";`,
      `  console.log(\`$NAME \${ok.length} \${ok.map((x) => x instanceof ${id}D ? "D" + x.e : "B").join("")} \${${id}B.lg.join(",")} \${cps}\`);`];
    return { decls, lines };
  },
};
