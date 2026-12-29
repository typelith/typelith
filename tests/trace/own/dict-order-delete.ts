// String-keyed dictionary: JS key order under mixed insert / delete / integer-like keys, across the
// linear-scan size, the tombstone compaction boundary and the readers (keys / values / entries /
// JSON / spread / rest / for-in / in).
let seed = 12345;
function rnd(n: number): number {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return Math.floor(seed / 65536) % n;
}
function show(d: Record<string, number>): string {
  return Object.keys(d).join(",") + "|" + Object.values(d).join(",");
}

// small -> large -> small, deletes in the middle, re-insert moves to the end
const a: Record<string, number> = {};
for (let i = 0; i < 12; i++) a["k" + i] = i;
console.log(show(a));
delete a["k3"]; delete a["k0"]; delete a["k11"]; delete a["nope"];
console.log(show(a), "k3" in a, "k4" in a, a["k3"], a["k4"]);
a["k3"] = 33; a["k0"] = 100;
console.log(show(a));
a["k5"] = 55;
console.log(show(a));
for (let i = 0; i < 12; i++) delete a["k" + i];
console.log(show(a), Object.keys(a).length);
a["z"] = 1; a["y"] = 2;
console.log(show(a));

// integer-like keys come first ascending; deleting and re-adding them
const b: Record<string, number> = { x: 1, "5": 5, y: 2, "2": 2, "10": 10, z: 3, "1": 1 };
console.log(show(b));
for (let i = 0; i < 12; i++) b["w" + i] = i;
b["3"] = 3; b["100"] = 100; b["0"] = 0; b["4294967294"] = 7; b["4294967295"] = 8; b["01"] = 9; b["-1"] = 10;
console.log(show(b));
delete b["5"]; delete b["x"]; delete b["w3"]; delete b["0"];
console.log(show(b));
b["5"] = -5; b["x"] = -1; b["7"] = 7;
console.log(show(b));
console.log(JSON.stringify(b));
const spread: Record<string, number> = { ...b, tail: 1 };
console.log(show(spread));
const { x, "5": five, ...rest } = b;
console.log(x, five, show(rest));
let seen = "";
for (const k in b) { seen += k + ";"; }
console.log(seen);

// delete during for-in: removed keys not yet visited are skipped
const c: Record<string, number> = {};
for (let i = 0; i < 20; i++) c["c" + i] = i;
let visited = "";
for (const k in c) {
  visited += k + ",";
  if (k === "c2") { delete c["c3"]; delete c["c15"]; }
}
console.log(visited);
console.log(show(c));

// compaction boundary: delete just below / above half of the slots, with lookups in between
for (const kill of [9, 10, 11, 16, 17, 18, 31, 32, 33]) {
  const d: Record<string, number> = {};
  for (let i = 0; i < 32; i++) d["q" + i] = i;
  let sum = 0;
  for (let i = 0; i < kill && i < 32; i += 1) {
    delete d["q" + ((i * 7) % 32)];
    sum += d["q" + i] === undefined ? 1 : 0;
  }
  d["q0"] = 99;
  d["new"] = 1;
  console.log(kill, sum, show(d));
}

// delete everything, then reuse
const e: Record<string, number> = {};
for (let i = 0; i < 40; i++) e["e" + i] = i;
for (let i = 39; i >= 0; i--) delete e["e" + i];
console.log(Object.keys(e).length, show(e));
for (let i = 0; i < 40; i++) delete e["e" + i];
for (let i = 0; i < 40; i++) e["e" + (i % 10)] = i;
console.log(show(e));
for (let i = 0; i < 40; i++) delete e["e" + i];
console.log(show(e));

// queue-like: insert newest, delete oldest
const q: Record<string, number> = {};
let head = 0;
for (let i = 0; i < 300; i++) {
  q["j" + i] = i;
  if (i >= 20) { delete q["j" + head]; head++; }
  if (i % 37 === 0) console.log(i, show(q));
}
console.log(show(q), q["j" + (head - 1)], q["j" + head]);

// random mixed workload with string keys and integer-like keys, checked through keys/values and lookups
const names = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l", "m", "n", "o", "p", "0", "1", "2", "3", "7", "12", "99", "x-y", ""];
const r: Record<string, number> = {};
let acc = 0;
for (let step = 0; step < 3000; step++) {
  const k = names[rnd(names.length)]!;
  const op = rnd(10);
  if (op < 4) r[k] = step;
  else if (op < 8) delete r[k];
  else if (op === 8) acc += r[k] === undefined ? 1 : r[k]! % 7;
  else acc += k in r ? 3 : 5;
  if (step % 250 === 0) console.log(step, acc, show(r));
}
console.log(acc, show(r), JSON.stringify(r));
console.log(Object.entries(r).map(([k2, v]) => k2 + "=" + v).join(" "));

// JSON.parse objects (prebuilt index, integer-like keys) are mutated the same way
let text = "{";
for (let i = 0; i < 20; i++) text += (i > 0 ? "," : "") + '"p' + i + '":' + i;
text += "}";
const p = JSON.parse(text) as Record<string, number>;
delete p["p4"]; delete p["p0"]; p["p4"] = 44; p["3"] = 3; p["p19"] = 190;
console.log(show(p));
const p2 = JSON.parse('{"b":1,"2":2,"a":3,"1":4,"c":5,"d":6,"e":7,"f":8,"g":9,"h":10,"i":11}') as Record<string, number>;
delete p2["2"]; delete p2["a"]; p2["2"] = 22; p2["a"] = 33; p2["0"] = 0;
console.log(show(p2));
const revived = JSON.parse('{"a":1,"b":2,"c":3,"d":4,"e":5,"f":6,"g":7,"h":8,"i":9,"j":10}', (k, v) => (typeof v === "number" && v % 2 === 0 ? undefined : v));
console.log(JSON.stringify(revived));

// a replacer that deletes most keys while stringify walks them (the dictionary compacts mid-walk)
{
  const o: { [k: string]: number } = {};
  for (let i = 0; i < 12; i++) o["k" + i] = i;
  const s = JSON.stringify(o, (k: string, v: unknown): unknown => {
    if (k === "k0") { for (let i = 1; i <= 8; i++) delete o["k" + i]; }
    return v;
  });
  console.log(s);
}
