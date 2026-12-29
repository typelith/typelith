// Shared family: module-level helpers (PRELUDE of gen.mjs) called by different snippets with different types: generic identity / box / closure registry / multi-parameter functions;
// values pass through them and are used again; release's closed-world analysis and specialization must hold for the whole program's call combinations.

export const sharedSnippets = {
  shared(G) {
    const { ri, pick } = G;
    const val = () => pick([G.edge(), G.strLit(), "null", `[${ri(4)}, ${G.edge()}]`, `{ k: ${ri(9)} }`, `new P_Cell<number>(${G.edge()})`, "true", "undefined"]);
    const lines = [`  const out: string[] = [];`];
    for (let i = 0; i < 3 + ri(6); i++) {
      switch (ri(8)) {
        case 0: lines.push(`  out.push(P_show(P_id(${val()})), P_show(P_via(() => ${val()})), P_show(P_pass([${val()}, ${val()}])));`); break;
        case 1: { const [ty, v] = pick([["number", G.edge()], ["string | null", pick(["null", G.strLit()])], ["unknown", val()], ["number[]", `[${ri(3)}, -0]`]]);
          lines.push(`  { const c = new P_Cell<${ty}>(${v}); out.push(P_show(c.get()), String(c.n)); }`); break; }
        case 2: lines.push(`  P_reg.push((x) => ${pick(["x * 2", `"r" + x`, "x | 0", "-x"])});`, `  out.push(P_reg.map((f) => P_show(f(${G.edge()}))).join("|"));`); break;
        case 3: lines.push(`  out.push(P_poly(${pick([`{ k: ${ri(9)} }`, `[${ri(3)}]`, G.strLit(), "null", `new P_Cell<number>(${ri(5)})`])}));`); break;
        case 4: lines.push(`  { let acc = 0; for (let j = 0; j < ${2 + ri(9)}; j++) acc = P_id(acc + P_via(() => j * ${G.edge()})); out.push(P_show(acc)); }`); break;
        case 5: lines.push(`  { const c = new P_Cell<number | string>(${ri(9)}); for (let j = 0; j < 3; j++) { const v = c.get(); c.set(typeof v === "number" ? v + 0.5 : v.length); } out.push(P_show(c.get())); }`); break;
        case 6: lines.push(`  out.push(P_show(${G.numExpr(["1", "2"], 3)}));`); break;
        default: lines.push(`  out.push(P_pass([${G.strLit()}, ${G.strLit()}]).map((s) => P_id(s).length).join(""));`); break;
      }
    }
    lines.push(`  console.log(\`$NAME \${out.join(" ")}\`);`);
    return { lines };
  },
};
