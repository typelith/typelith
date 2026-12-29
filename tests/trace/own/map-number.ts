// Map with number keys, including floats, negative zero and large values.
const m = new Map<number, string>();
m.set(1, "a");
m.set(1.5, "b");
m.set(-0, "zero");
m.set(2 ** 40, "big");
m.set(-7, "neg");
console.log(m.size, m.get(1), m.get(1.5), m.get(0), m.get(-0), m.get(2 ** 40), m.get(-7), m.get(2));
m.set(0, "zero2");
console.log(m.size, m.get(-0));
for (const k of m.keys()) console.log(k, m.get(k));
const sq = new Map<number, number>();
for (let i = 0; i < 1000; i++) sq.set(i, i * i);
let s = 0;
for (let i = 0; i < 1000; i += 37) s += sq.get(i)!;
console.log(sq.size, s);
