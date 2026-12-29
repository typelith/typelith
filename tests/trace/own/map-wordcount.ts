// Word frequency counting with a Map, then sorting entries.
const text = "the quick brown fox jumps over the lazy dog the fox barks and the dog runs";
const counts = new Map<string, number>();
for (const w of text.split(" ")) counts.set(w, (counts.get(w) ?? 0) + 1);
console.log(counts.size);
const entries: { w: string; n: number }[] = [];
counts.forEach((n, w) => entries.push({ w, n }));
entries.sort((a, b) => (b.n !== a.n ? b.n - a.n : a.w < b.w ? -1 : a.w > b.w ? 1 : 0));
for (const e of entries.slice(0, 5)) console.log(e.w, e.n);
const letters = new Map<string, number>();
for (const c of text) if (c !== " ") letters.set(c, (letters.get(c) ?? 0) + 1);
let top = "";
let topN = 0;
for (const c of letters.keys()) {
  const n = letters.get(c)!;
  if (n > topN) {
    topN = n;
    top = c;
  }
}
console.log(top, topN, letters.size);
