// NaN and -0 keys use SameValueZero.
const m = new Map<number, string>();
m.set(NaN, "nan");
console.log(m.get(NaN), m.has(NaN), m.get(0 / 0), m.size);
m.set(0 / 0, "nan2");
console.log(m.size, m.get(NaN));
m.set(0, "z");
console.log(m.get(-0), m.has(-0));
const s = new Set<number>();
s.add(NaN);
s.add(NaN);
s.add(0);
s.add(-0);
console.log(s.size, s.has(NaN), s.has(-0));
for (const v of s.values()) console.log(v);
