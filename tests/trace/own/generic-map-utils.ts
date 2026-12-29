// Generic helpers over Map and arrays.
function groupBy<T, K>(xs: T[], key: (x: T) => K): Map<K, T[]> {
  const m = new Map<K, T[]>();
  for (const x of xs) {
    const k = key(x);
    const g = m.get(k);
    if (g === undefined) m.set(k, [x]);
    else g.push(x);
  }
  return m;
}
const words = ["apple", "avocado", "banana", "blueberry", "cherry", "akee"];
const byFirst = groupBy(words, (w) => w[0]!);
for (const k of byFirst.keys()) console.log(k, byFirst.get(k)!.join(","));
const byLen = groupBy([1, 22, 333, 4, 55, 6666], (n) => String(n).length);
for (const k of byLen.keys()) console.log(k, byLen.get(k)!.length);
function zip<A, B>(as: A[], bs: B[]): { a: A; b: B }[] {
  const out: { a: A; b: B }[] = [];
  for (let i = 0; i < as.length && i < bs.length; i++) out.push({ a: as[i]!, b: bs[i]! });
  return out;
}
console.log(zip([1, 2, 3], ["x", "y"]).map((p) => `${p.a}${p.b}`).join(" "));
function uniq<T>(xs: T[]): T[] {
  const seen = new Set<T>();
  const out: T[] = [];
  for (const x of xs) {
    if (!seen.has(x)) {
      seen.add(x);
      out.push(x);
    }
  }
  return out;
}
console.log(uniq([3, 1, 3, 2, 1, NaN, NaN, 0, -0]).join(","), uniq(["b", "a", "b"]).join(""));
