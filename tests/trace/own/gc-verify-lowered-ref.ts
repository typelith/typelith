// Under gc-verify-stack (LITH_GC=verify-stack=N) the substring temporaries below are freed while dead
// stack slots still hold their lowered-isRef form (ref - HEAP_REF_MIN), which lies just below their page.
// The near-miss check used to blame that word on the page first block and abort with
// "freed ... while stack slot ... held nearby ..."; the program itself never reads those slots.

function pick(s: string, k: number): string {
  if (k === 0) return s;
  return s.substring(0, k);
}

function strings(n: number): number {
  const base = "abcdefghij";
  const freq = new Map<string, number>();
  let total = 0;
  for (let i = 0; i < n; i++) {
    const k = i % 4;
    const a = base.substring(i % 7, (i % 7) + k);
    const whole = base.substring(0, 10);
    const e = (i % 3 === 0 ? "" : "x") + a;
    const f = a + "";
    freq.set(e, (freq.get(e) ?? 0) + 1);
    total += whole.length + f.length + e.length;
    const g = pick(base, k);
    total += g.length + base.length;
    const h = base.slice(0) + base.slice(2, 5);
    total += h.charCodeAt(h.length - 1);
  }
  let keys = "";
  for (const [key, v] of freq) keys += key + ":" + v + ",";
  return total * 7 + keys.length + base.length;
}

console.log("strings", strings(200000));
