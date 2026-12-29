// Miscellaneous family: number formatting and parsing (toFixed / toPrecision / toExponential / toString(radix), Number(), parseInt / parseFloat, JSON round trips),
// exceptions thrown in callbacks passing through library functions (sort comparator, forEach, map, getter, toString, iterator close), labeled blocks, spread / rest / default parameters,
// BigInt arithmetic and mixed comparison, async generators and for await.

export const miscSnippets = {
  numfmt(G) {
    const { ri, pick } = G;
    const n = () => pick([G.edge(), "0.1", "123.456", "1e-7", "0.000001234", "-1.005", "1.45", "2.5", "1e21", "999.995", "-0", "1234.5678", "0.5", "5e-324", "1.7976931348623157e308", "123456789012345680000"]);
    const lines = [`  const out: string[] = [];`, `  const f = (s: () => string): void => { try { out.push(s()); } catch (e) { out.push(tg(e)); } };`];
    const k = 4 + ri(8);
    for (let i = 0; i < k; i++) {
      switch (ri(9)) {
        case 0: lines.push(`  f(() => (${n()}).toFixed(${pick(["0", "1", "2", "5", "20", "101"])}));`); break;
        case 1: lines.push(`  f(() => (${n()}).toPrecision(${pick(["1", "2", "6", "21", "0"])}));`); break;
        case 2: lines.push(`  f(() => (${n()}).toExponential(${pick(["0", "2", "10"])}));`); break;
        case 3: lines.push(`  f(() => (${pick(["255", "-255", "4294967295", "2147483648", "-0", "9007199254740993", "1e21", "35"])}).toString(${pick(["2", "16", "36", "10", "7"])}) + "/" + (${n()}).toString(10));`); break; // the digits of non-integers in non-decimal radices are implementation defined (spec), so only integers are tested
        case 4: lines.push(`  f(() => sh(Number(${pick(['"  12  "', '"0x1f"', '"0b101"', '"1e1000"', '""', '"-0"', '"Infinity"', '"1_000"', '"12px"', '"\\n"', '".5"', '"5."', '"+-1"', '"0o17"', '"  -0x10"'])})));`); break;
        case 5: lines.push(`  f(() => sh(parseInt(${pick(['"08"', '"0x1f"', '"  -12.9e3"', '"zz"', '"123abc"', '"-0"', '"1e3"'])}${pick(["", ", 16", ", 36", ", 2", ", 1"])})) + "/" + sh(parseFloat(${pick(['"3.14abc"', '".5e-3x"', '"-Infinityx"', '"-.0"', '"1e"', '"0x10"'])})));`); break;
        case 6: lines.push(`  f(() => JSON.stringify([${n()}, ${n()}, { a: ${n()} }]) + "|" + JSON.stringify(JSON.parse("[${pick(["1e21", "-0", "0.1", "1E+2", "-1.5e-7", "123456789012345678901234567890"])}]") as unknown));`); break;
        case 7: lines.push(`  f(() => String(${n()}) + "/" + (${n()} + "") + "/" + \`\${${n()}}\` + "/" + [${n()}, ${n()}].join());`); break;
        default: lines.push(`  f(() => [Number.isInteger(${n()}), Number.isSafeInteger(${n()}), Number.isFinite(${n()}), Number.isNaN(${n()}), Math.sign(${n()}), Math.hypot(3, 4), Math.cbrt(27)].join(","));`); break;
      }
    }
    lines.push(`  console.log(\`$NAME \${out.join(" ")}\`);`);
    return { lines };
  },
  /** Exceptions in callbacks passing through library functions; iterators closed by break / throw / destructuring; labeled blocks; spread, rest, default parameters. */
  callbacks(G) {
    const { ri, pick } = G;
    const lines = [`  let log = "";`, `  const T: number[] = [0, 1, 2];`, `  const boom = (k: number): never => { throw new Error("b" + k); };`,
      `  const note = (s: string): void => { log += s; };`];
    const id = G.fresh("It");
    // the class is at module top level: a class declared in a function capturing locals is a subset rejection (TSS1010).
    const decls = [`class ${id} { n = 0; lim: number; note: (s: string) => void; constructor(lim: number, note: (s: string) => void) { this.lim = lim; this.note = note; } [Symbol.iterator](): Iterator<number> { const self = this; return { next(): IteratorResult<number> { self.note("n"); return self.n < self.lim ? { value: self.n++, done: false } : { value: undefined, done: true }; }, return(): IteratorResult<number> { self.note("R"); return { value: undefined, done: true }; } }; } }`];
    const k = 3 + ri(6);
    for (let i = 0; i < k; i++) {
      const t = `T[${ri(3)}]!`;
      const body = (() => {
        switch (ri(10)) {
          case 0: return `[3, 1, 2, ${ri(5)}].sort((a, b) => { if (a === ${t} || b === ${t}) boom(1); return a - b; })`;
          case 1: return `new Map([[1, "a"], [2, "b"]]).forEach((v, k) => { log += v; if (k === ${t}) boom(2); })`;
          case 2: return `[1, 2, 3].map((x) => x === ${t} ? boom(3) : x * 2).join()`;
          case 3: return `(() => { for (const x of new ${id}(${2 + ri(3)}, note)) { log += x; if (x === ${t}) ${pick(["break", "boom(4)", "return 7"])}; } return 0; })()`;
          case 4: return `(() => { const [a = -1, b = -2] = new ${id}(${ri(4)}, note); return String(a) + String(b); })()`;
          case 5: return `(() => { let r = 0; blk: { r = 1; if (${t} > 0) break blk; r = 2; } outer: { try { if (${t} === 1) break outer; r += 10; } finally { r += 100; } } return r; })()`;
          case 6: return `((a: number, b: number = a * 2, ...rest: number[]): string => a + ":" + b + ":" + rest.join("+"))(${pick(["...([1, 2, 3, 4] as const)", "5", "1, undefined, 7", "...([9] as const)"])})`;
          case 7: return `({ toString(): string { log += "T"; return ${t} ? "s" : boom(5); } }) + "!"`;
          case 8: return `((): number => { const o = { get g(): number { log += "G"; return ${t} === 2 ? boom(6) : 4; } }; return o.g + o.g; })()`;
          default: return `Array.from(new ${id}(${1 + ri(3)}, note), (x) => x === ${t} ? boom(7) : x * 3).join("/")`;
        }
      })();
      lines.push(`  try { log += "=" + String(${body}); } catch (e) { log += "!" + tg(e); }`);
    }
    lines.push(`  console.log(\`$NAME \${log}\`);`);
    return { lines, decls };
  },
  bigints(G) {
    const { ri, pick } = G;
    const b = () => `B(${pick(["0n", "1n", "-1n", "7n", "-7n", "2n ** 64n", "-(2n ** 63n)", "9007199254740993n", "123456789012345678901234567890n", "255n", "-0n"])})`;
    const lines = [`  const out: string[] = [];`, `  const f = (s: () => string): void => { try { out.push(s()); } catch (e) { out.push(tg(e)); } };`, `  const B = (x: bigint): bigint => x;`];
    for (let i = 0; i < 3 + ri(6); i++) {
      switch (ri(6)) {
        case 0: lines.push(`  f(() => String((${b()}) ${pick(["+", "-", "*", "/", "%", "**", "&", "|", "^", "<<", ">>"])} (${pick(["1n", "3n", "-2n", "64n", "0n", "5n"])})));`); break;
        case 1: lines.push(`  f(() => [BigInt.asIntN(${pick(["8", "32", "64"])}, ${b()}), BigInt.asUintN(${pick(["8", "32", "64"])}, ${b()})].join(","));`); break;
        case 2: lines.push(`  f(() => [${b()} < ${b()}, ${b()} === ${b()}, ${b()} > ${b()}, typeof ${b()}, ${b()} ? "t" : "f"].join(","));`); break;
        case 3: lines.push(`  f(() => (${b()}).toString(${pick(["2", "16", "36"])}) + "/" + BigInt(${pick(['"0x1f"', '"  12 "', '"-99"', "12", "1e3", "2147483648"])}).toString());`); break;
        case 4: lines.push(`  f(() => String(Number(${b()})) + "/" + String(BigInt(${pick(["1.5", "NaN", "-0", "9007199254740992"])})));`); break;
        default: lines.push(`  f(() => { let s = 0n; for (let i = 0n; i < ${pick(["10n", "70n"])}; i++) s = s * 3n + i; return s.toString() + "/" + (s % 1000000007n); });`); break;
      }
    }
    lines.push(`  console.log(\`$NAME \${out.join(" ")}\`);`);
    return { lines };
  },
  asyncgen(G) {
    const { ri, pick } = G;
    const lines = [`  let log = "";`,
      `  async function* ag(n: number): AsyncGenerator<number, string, undefined> { try { for (let i = 0; i < n; i++) { await null; log += "a" + i; if (i === ${ri(4)}) ${pick(["throw new Error(\"ag\")", "continue", "return \"early\""])}; yield i * ${1 + ri(3)}; } } finally { log += "F"; } return "done"; }`];
    const k = 1 + ri(3);
    for (let i = 0; i < k; i++) {
      switch (ri(3)) {
        case 0: lines.push(`  try { for await (const v of ag(${1 + ri(4)})) { log += "v" + v; if (v === ${ri(4)}) break; } } catch (e) { log += "!" + tg(e); }`); break;
        case 1: lines.push(`  { const it = ag(${1 + ri(4)}); try { let r = await it.next(); while (!r.done) { log += "y" + r.value; r = await it.next(); } log += "r" + r.value; } catch (e) { log += "!" + tg(e); } }`); break;
        default: lines.push(`  { const it = ag(${2 + ri(3)}); try { log += "y" + (await it.next()).value; const rr = await it.return("x"); log += "R" + rr.done + String(rr.value); } catch (e) { log += "!" + tg(e); } }`); break;
      }
    }
    lines.push(`  console.log(\`$NAME \${log}\`);`);
    return { async: true, lines };
  },
};
