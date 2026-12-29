// A string of exactly one code unit is a shared immortal string (String.fromCharCode(x) allocates neither a rest argument array nor a code unit buffer; slice / charAt / substring /
// split("") / single characters built from buffers all take the same table). Only values are observable: content, length, ===, use as Map / Set keys, hashing, concatenation and comparison behave like freshly allocated strings;
// the modulo of ToUint16 (negative, above 0xffff, fractional, NaN, Infinity); code units ≥ 256 are still allocated; producing many in a loop does not leak (correct under GC pressure too).

function codes(): number[] {
  return [0, 1, 65, 97, 127, 128, 200, 255, 256, 0x3b1, 0xd800, 0xffff, 0x10000, 0x10041, -1, -65, 65.9, -0.5, 1e10, 4294967297, NaN, Infinity, -Infinity];
}

function show(s: string): string {
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
  return s.length + ":" + out.join(",");
}

function fromCharCodes(): void {
  const line: string[] = [];
  for (const c of codes()) line.push(show(String.fromCharCode(c)));
  console.log(line.join(" "));
  // literal arguments (single element), several arguments and spread work as usual
  console.log(show(String.fromCharCode(72)), show(String.fromCharCode(72, 105)), show(String.fromCharCode(...[1, 2, 3])), show(String.fromCharCode()));
  // several literal arguments (each ToUint16, the result is ASCII or UTF-16 by content)
  const cs = codes();
  for (let i = 0; i + 3 < cs.length; i += 2) {
    console.log(show(String.fromCharCode(cs[i]!, cs[i + 1]!)), show(String.fromCharCode(cs[i]!, 0x41, cs[i + 2]!, cs[i + 3]!)));
  }
  const c = 0x20ac;
  console.log(show(String.fromCharCode(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f))), String.fromCharCode(104, 105) === "hi");
  let x = 96;
  const f = (): number => ++x;
  console.log(String.fromCharCode(f()) + String.fromCharCode(f()) + String.fromCharCode(f()), x);
}

function identityIsInvisible(): void {
  const a = String.fromCharCode(97);
  const b = "abc".slice(0, 1);
  const c = "xa".charAt(1);
  const d = "a";
  const e = ["q", "a"].join("").substring(1);
  console.log(a === b, b === c, c === d, d === e, a === "a", a < "b", a.localeCompare("a"));
  const m = new Map<string, number>();
  m.set(a, 1);
  m.set(b, (m.get(b) ?? 0) + 1);
  m.set(c, (m.get(c) ?? 0) + 1);
  console.log(m.size, m.get("a"), m.get(e));
  const set = new Set<string>();
  for (const ch of "banana".split("")) set.add(ch);
  console.log([...set].join("|"), set.has(String.fromCharCode(110)));
  const o: { [k: string]: number } = {};
  o[a] = 5;
  o["a"] = (o["a"] ?? 0) + 1;
  console.log(o[c], JSON.stringify(o));
  // changing the variable does not affect the same single string held elsewhere
  let s = a;
  s += "z";
  console.log(s, a, b, s.length, a.length);
}

function wide(): void {
  const g = String.fromCharCode(0x3b1);
  const h = "βα".slice(1);
  console.log(g === h, show(g), show(h), g + h, g.toUpperCase(), "ÿ".charCodeAt(0), String.fromCharCode(255) === "ÿ");
}

function churn(n: number): number {
  let acc = 0;
  let last = "";
  for (let i = 0; i < n; i++) {
    const ch = String.fromCharCode(32 + (i % 300));
    const piece = (ch + "xyz").slice(i % 4, (i % 4) + 1);
    acc += ch.charCodeAt(0) + piece.charCodeAt(0) + piece.length;
    if (i % 1000 === 0) last += ch;
  }
  return acc * 7 + last.length + last.charCodeAt(3);
}

fromCharCodes();
identityIsInvisible();
wide();
console.log(churn(200000));
