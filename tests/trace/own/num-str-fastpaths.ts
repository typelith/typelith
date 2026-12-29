// The runtime's guest fast paths against the general algorithms: integer toString,
// parseFloat / Number(string) of short decimal literals, ASCII toUpperCase / toLowerCase, and the
// string builders on i16 buffers (join, repeat, padStart, replaceAll, JSON).
let seed = 20261022;
function rnd(n: number): number {
  seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
  return (seed >>> 8) % n;
}
let h = 0;
function mix(s: string): void {
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  h = (Math.imul(h, 31) + 10) | 0;
}
function digits(n: number): string {
  let s = "";
  for (let i = 0; i < n; i++) s += String.fromCharCode(48 + rnd(10));
  return s;
}

// integers: every magnitude up to 2^53, both signs, the int32 boundary
const ints: number[] = [0, -0, 1, -1, 9, 10, 99, 100, 2147483647, 2147483648, -2147483648, -2147483649,
  4294967295, 4294967296, 9007199254740991, -9007199254740991, 9007199254740992, 1e15, 1e16, 1e21, 123456789012345];
for (const x of ints) console.log(String(x), x.toString(), (x + 0.5).toString());
for (let i = 0; i < 4000; i++) {
  const mag = Math.pow(10, rnd(17));
  let x = Math.floor((rnd(1000000) / 1000000) * mag) + rnd(1000);
  if (rnd(2) === 0) x = -x;
  mix(x.toString());
  mix(String(x * 4));
}
console.log("ints", h);

// short decimal literals: <= 15 significant digits, exponents around the fast-path limits
h = 0;
const lits: string[] = ["0", "-0", "0.0", "00012", "1.5", ".5", "5.", "+.5e-3", "1e22", "1e23", "123456789012345e7",
  "123456789012345e8", "9.99999999999999e22", "1e-22", "1e-23", "0.000001", "1234567890123456", "3.14159", "-2.5E+3",
  "1e", "1e+", "7e-0", "12.34.5", "1_0", "0x10", "  42  ", "4e00001", "4e10000", "-.e1"];
for (const s of lits) console.log(JSON.stringify(s), parseFloat(s), Number(s));
for (let i = 0; i < 6000; i++) {
  const nd = 1 + rnd(16);
  let s = digits(nd);
  const dot = rnd(nd + 2);
  if (dot <= nd) s = s.slice(0, dot) + "." + s.slice(dot);
  if (rnd(3) === 0) s += (rnd(2) === 0 ? "e" : "E") + (rnd(3) === 0 ? "-" : rnd(2) === 0 ? "+" : "") + String(rnd(40));
  if (rnd(4) === 0) s = "-" + s;
  const a = parseFloat(s);
  const b = Number(s);
  mix(String(a));
  mix(String(b));
  if (i < 12) console.log(s, a, b);
}
console.log("decimals", h);

// case mapping: ASCII strings take the one-pass path, others the tables
h = 0;
for (let i = 0; i < 3000; i++) {
  let s = "";
  const n = rnd(20);
  for (let k = 0; k < n; k++) s += String.fromCharCode(32 + rnd(95));
  if (i % 7 === 0) s += "ßΣİ";
  mix(s.toUpperCase());
  mix(s.toLowerCase());
}
console.log("case", h, "Hello, World! 123".toUpperCase(), "Hello, World! 123".toLowerCase(), "ΑΣ".toLowerCase());

// builders
h = 0;
for (let i = 0; i < 500; i++) {
  const w = digits(rnd(6)) + "ab\"\\\n" + String.fromCharCode(rnd(40));
  mix([w, "x", String(i), w].join(rnd(2) === 0 ? "" : ", "));
  mix(w.repeat(rnd(5)));
  mix(w.padStart(rnd(30), "-=").padEnd(rnd(40), "*"));
  mix(w.replaceAll("a", "<$&>"));
  mix(JSON.stringify({ w: w, n: i / 8, a: [w, i] }));
  const back = JSON.parse(JSON.stringify([w, i * 1.25, -i, "\ud800"])) as unknown[];
  mix(String(back[0]) + String(back[1]) + String(back[2]));
}
console.log("builders", h);
