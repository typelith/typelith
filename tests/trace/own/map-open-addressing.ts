// Hash -1 is reserved for dead positions; -1 and 0 still remain different keys.
// Exercise tombstones, NaN and undefined across compaction, growth and shrink.
const m = new Map<unknown, number>();
const keys: unknown[] = [NaN, -0, -1, undefined, null, true, false, "0", "-1", Infinity, -Infinity];
for (let i = 0; i < keys.length; i++) m.set(keys[i], i);
const it = m.entries();
console.log(it.next().value);
m.delete(NaN);
m.delete(-1);
m.set(NaN, 99);
m.set(-1, 98);
for (let i = 1; i < 200; i++) m.set(i * 65536, i);
for (let i = 1; i < 198; i++) m.delete(i * 65536);
for (let i = 0; i < keys.length; i++) console.log(i, m.has(keys[i]), m.get(keys[i]));
for (let x = it.next(); !x.done; x = it.next()) console.log("next", x.value);
for (let r = 0; r < 20; r++) {
  m.delete(NaN); m.set(NaN, r);
  m.delete(-1); m.set(-1, r + 1);
  m.delete(undefined); m.set(undefined, r + 2);
}
console.log(m.size, m.get(NaN), m.get(-1), m.get(0), m.get(undefined));
const after = m.keys();
console.log(after.next().value);
m.clear(); m.set(NaN, 7); m.set(-1, 8);
console.log(after.next().value, after.next().value, after.next().done);
const s = new Set<number>();
for (let i = 0; i < 100; i++) s.add(i);
s.add(NaN); s.add(-0); s.add(-1);
for (const k of s) {
  if (k === 0) for (let i = 1; i < 98; i++) s.delete(i);
  console.log("set", k);
}
console.log(s.has(NaN), s.delete(NaN), s.has(NaN), s.has(-1));

const entries = m.entries();
const first = entries.next();
const second = entries.next();
if (!first.done && !second.done) {
  console.log(first.value !== second.value, first.value, second.value);
  first.value[1] = 42;
  console.log(second.value[1], m.get(first.value[0]));
}
