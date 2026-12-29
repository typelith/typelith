// Regex family: random patterns (groups, named groups, non-capturing groups, lookahead / lookbehind, backreferences, greedy / lazy quantifiers, anchors, classes) × random short inputs × the APIs
// (test, repeated exec and lastIndex under g / y, replace $ patterns and callbacks, split, match, matchAll, search).
// Inputs are short (≤ 10 code units) and quantifier nesting is bounded, avoiding catastrophic backtracking. Under /u, V8 reports empty matches of \B and negative lookarounds (?!...) / (?<!...)
// in the middle of astral surrogate pairs, against ECMA-262 §22.2.7.2 AdvanceStringIndex;
// patterns with \b / \B or negative lookarounds get no astral input.

function pattern(G, groups, depth) {
  const { ri, pick, chance } = G;
  const atom = () => {
    if (depth > 0 && chance(0.3)) {
      const inner = pattern(G, groups, depth - 1);
      const k = ri(8);
      if (k <= 2) { groups.n++; return `(${inner})`; }
      if (k === 3) { groups.n++; const nm = `n${groups.names.length}`; groups.names.push(nm); return `(?<${nm}>${inner})`; }
      if (k === 4) return `(?:${inner})`;
      if (k === 5 || k === 6) {
        const op = pick(["=", "!"]);
        if (op === "!") groups.negativeLookaround = true;
        return `(?${k === 6 ? "<" : ""}${op}${inner})`;
      }
      return `(?:${inner}|${pick(["a", "", "b"])})`;
    }
    if (groups.n > 0 && chance(0.12)) return `\\${1 + ri(groups.n)}`;
    if (groups.names.length && chance(0.05)) return `\\k<${pick(groups.names)}>`;
    if (chance(0.1)) { groups.wordBoundary = true; return pick(["\\b", "\\B"]); }
    return pick(["a", "b", "c", "x", ".", "[abc]", "[^a]", "\\d", "\\w", "\\s", "[a-c]", "^", "$", "A", "\\.", "é", "[\\s\\S]"]);
  };
  const quant = () => pick(["", "", "", "*", "+", "?", "{0,2}", "{1,3}", "{2}"]) + (chance(0.3) ? "?" : "");
  const seq = () => {
    let s = "";
    for (let i = 1 + ri(4); i > 0; i--) {
      const a = atom();
      // anchors, boundaries and lookarounds get no quantifier (with one it is a syntax error under u).
      s += a + (/^(\^|\$|\\b|\\B|\(\?[=!<])/.test(a) ? "" : quant());
    }
    return s;
  };
  return chance(0.25) ? `${seq()}|${seq()}` : seq();
}

export const regexSnippets = {
  regex(G) {
    const { ri, pick, chance } = G;
    let groups, src, flags;
    for (;;) { // at generation Node itself checks the pattern is valid (an invalid literal is the subset rejection TSS1037, not a finding)
      groups = { n: 0, names: [], wordBoundary: false, negativeLookaround: false };
      src = pattern(G, groups, 2);
      flags = [..."gimsuyd"].filter(() => chance(0.3)).join("");
      try { new RegExp(src, flags); break; } catch { /* try another */ }
    }
    // Keep the historical draw after the word-boundary guard. The lookaround
    // restriction changes the input alphabet only, preserving later choices (seed 213).
    const astral = !groups.wordBoundary && chance(0.4) && !groups.negativeLookaround;
    const input = () => JSON.stringify(Array.from({ length: ri(11) }, () => pick(["a", "b", "c", "x", "A", " ", "1", "_", "\n", ".", "é", ...(astral ? ["😀"] : [])])).join(""));
    const lit = `/${src.replaceAll("/", "\\/")}/${flags}`;
    const re = chance(0.7) ? lit : `new RegExp(${JSON.stringify(src)}, ${JSON.stringify(flags)})`;
    const lines = [`  const out: string[] = [];`, `  const f = (s: () => unknown): void => { try { out.push(JSON.stringify(s()) ?? "u"); } catch (e) { out.push(e instanceof SyntaxError ? "SE" : tg(e)); } };`,
      `  const re = ${re};`, `  const ins = [${Array.from({ length: 2 + ri(4), }, input).join(", ")}];`, `  for (const s of ins) {`];
    const ops = [
      `    f(() => { re.lastIndex = 0; return re.test(s); });`,
      `    f(() => { re.lastIndex = 0; const r: unknown[] = []; let m: RegExpExecArray | null; let n = 0; while ((m = re.exec(s)) !== null && n++ < 12) { r.push(m.index, [...m], m.groups ?? null, re.lastIndex); if (!re.global && !re.sticky) break; if (m[0] === "") re.lastIndex += re.unicode && (s.codePointAt(re.lastIndex) ?? 0) > 0xffff ? 2 : 1; } return r; });`,
      `    f(() => s.replace(re, ${pick([`"[$&]"`, `"<$1|$\`|$'>"`, `"$$"`, `"{$<n0>}"`])}));`,
      `    f(() => s.replace(re, (m: string, ...rest: unknown[]) => "(" + m.length + ":" + rest.length + ")"));`,
      `    f(() => s.split(re${pick(["", ", 2"])}));`,
      `    f(() => s.match(re));`,
      `    f(() => s.search(re));`,
      `    f(() => re.global ? [...s.matchAll(re)].map((m) => [m.index, m[0], m.length]) : "ng");`,
      `    f(() => re.global ? s.replaceAll(re, "#") : s.replace(re, "#"));`,
    ];
    for (let i = 0; i < 2 + ri(4); i++) lines.push(pick(ops));
    lines.push(`  }`, `  console.log(\`$NAME \${re.source} \${re.flags} \${out.join(" ")}\`);`);
    return { lines };
  },
};
