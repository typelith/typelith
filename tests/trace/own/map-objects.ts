// Maps keyed by object identity and maps with object values.
class Key {
  constructor(public name: string) {}
}
const k1 = new Key("a");
const k2 = new Key("a");
const m = new Map<Key, number>();
m.set(k1, 1);
m.set(k2, 2);
console.log(m.size, m.get(k1), m.get(k2), m.get(new Key("a")));
interface Rec {
  hits: number;
  last: string;
}
const recs = new Map<string, Rec>();
const log = ["a", "b", "a", "c", "a", "b"];
log.forEach((s, i) => {
  const r = recs.get(s);
  if (r === undefined) recs.set(s, { hits: 1, last: String(i) });
  else {
    r.hits++;
    r.last = String(i);
  }
});
recs.forEach((r, k) => console.log(k, r.hits, r.last));
const byArr = new Map<number[], string>();
const arr = [1];
byArr.set(arr, "x");
console.log(byArr.get(arr), byArr.get([1]));
