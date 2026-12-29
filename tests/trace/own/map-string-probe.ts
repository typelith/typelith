// String keys through the string-specialised hash / probe of Map and Set (packages/std/src/collections/collections.ts
// findStringSlot): string keys in erased (Ref), numeric and mixed storage; hash -1 ("glidpj" has djb2 hash -1,
// remapped to 0 as the dead marker); ASCII / wide / concatenated / sliced representations of one key; deletion,
// reinsertion and growth across the rehash boundaries; the empty string.
function show(label: string, xs: string[]): void {
  console.log(label, xs.join(","));
}

// the same key through every representation
const base = "key-" + "αβγ" + "-end";
const parts = ["key-", "αβγ", "-end"];
const m1 = new Map<string, number>();
m1.set(base, 1);
m1.set(parts.join(""), 2);
m1.set(parts[0]! + parts[1]! + parts[2]!, 3);
m1.set("key-αβγ-end".slice(0), 4);
console.log(m1.size, m1.get(base), m1.get("key-αβγ-end".slice(0, 100)), m1.has("key-αβγ-en"));
const ascii = "plain-ascii-key";
m1.set(ascii, 10);
m1.set("plain-" + "ascii-" + "key", 11);
m1.set("xplain-ascii-keyx".slice(1, 16), 12);
console.log(m1.size, m1.get(ascii));

// hash value -1 and the empty string
const m2 = new Map<string, string>();
m2.set("glidpj", "minus-one");
m2.set("", "empty");
m2.set("a", "a");
console.log(m2.get("glid" + "pj"), m2.get(""), m2.get("a"), m2.has("glidp"), m2.size);
console.log(m2.delete("glidpj"), m2.delete("glidpj"), m2.get("glidpj"), m2.size);
m2.set("glidpj", "again");
console.log(m2.get("glidpj"), m2.size);
const s2 = new Set<string>();
s2.add("glidpj");
s2.add("");
console.log(s2.has("glidpj"), s2.has(""), s2.has("x"), s2.size, s2.delete("glidpj"), s2.has("glidpj"));

// mixed storage: strings next to numbers, booleans, null, undefined, objects, NaN and -0
const obj = { v: 1 };
const mixed = new Map<unknown, string>();
mixed.set("1", "str1");
mixed.set(1, "num1");
mixed.set(true, "true");
mixed.set("true", "strtrue");
mixed.set(null, "null");
mixed.set("null", "strnull");
mixed.set(undefined, "undef");
mixed.set("undefined", "strundef");
mixed.set(obj, "obj");
mixed.set("[object Object]", "strobj");
mixed.set(NaN, "nan");
mixed.set("NaN", "strnan");
mixed.set(-0, "zero");
mixed.set("0", "strzero");
console.log(mixed.size, mixed.get("1"), mixed.get(1), mixed.get(true), mixed.get("true"), mixed.get(null), mixed.get("null"));
console.log(mixed.get(undefined), mixed.get("undefined"), mixed.get(obj), mixed.get("[object Object]"), mixed.get(NaN), mixed.get("NaN"));
console.log(mixed.get(0), mixed.get("0"), mixed.has(2), mixed.has("2"), mixed.get({ v: 1 }));
mixed.delete("1");
mixed.delete(1);
console.log(mixed.has("1"), mixed.has(1), mixed.size);
const smix = new Set<unknown>(["a", 1, "1", "a", 1, NaN, "NaN", NaN]);
console.log(smix.size, smix.has("a"), smix.has(1), smix.has("1"), smix.has(NaN), smix.has("NaN"), smix.has(2));

// a string looked up in a number-keyed map (through the unknown view) misses; a number in a string-keyed map misses
const nm = new Map<number, string>([[1, "one"], [2, "two"]]);
const nview = nm as unknown as Map<unknown, string>;
console.log(nview.get("1"), nview.has("2"), nview.delete("1"), nm.size, nview.get(1));
console.log(nm.size, nview.get("3"), nview.get(1));
const sm = new Map<string, number>([["1", 1]]);
const sview = sm as unknown as Map<unknown, number>;
console.log(sview.get(1), sview.has(1), sview.delete(1), sm.size, sview.get("1"));
const bm = new Map<boolean, string>([[true, "t"]]);
const bview = bm as unknown as Map<unknown, string>;
console.log(bview.get("true"), bview.has("true"), bview.get(true));

// growth, deletion and reinsertion across the rehash boundaries (capacity 4, 8, 16, ...)
const big = new Map<string, number>();
for (let n = 1; n <= 40; n++) {
  big.set("k" + n, n);
  if (n === 4 || n === 5 || n === 8 || n === 9 || n === 16 || n === 17 || n === 33) {
    let sum = 0;
    for (const [k, v] of big) sum += v + k.length;
    console.log(n, big.size, sum, big.get("k" + n), big.get("k1"), big.has("k" + (n + 1)));
  }
}
for (let n = 1; n <= 40; n += 2) big.delete("k" + n);
console.log(big.size, big.get("k2"), big.get("k3"), big.get("k40"));
for (let n = 1; n <= 40; n += 3) big.set("k" + n, -n);
show("order", Array.from(big.keys()));
for (let n = 2; n <= 40; n += 2) big.delete("k" + n);
console.log(big.size);
show("left", Array.from(big.entries()).map((e) => e[0] + "=" + e[1]));
big.clear();
console.log(big.size, big.get("k1"), big.has("k2"));
big.set("k1", 1);
console.log(big.size, big.get("k1"));

// deletion and insertion while iterating a string-keyed map (live iteration)
const live = new Map<string, number>();
for (let n = 0; n < 6; n++) live.set("l" + n, n);
const seen: string[] = [];
for (const [k, v] of live) {
  seen.push(k);
  if (v === 1) {
    live.delete("l2");
    live.delete("l1");
    live.set("l1", 100);
  }
  if (v === 3) live.set("late" + v, 33);
  if (seen.length > 20) break;
}
show("live", seen);
show("live-final", Array.from(live.keys()));
const lset = new Set<string>(["a", "b", "c", "d"]);
const lseen: string[] = [];
for (const x of lset) {
  lseen.push(x);
  if (x === "a") {
    lset.delete("b");
    lset.add("e");
  }
  if (x === "c") {
    lset.delete("a");
    lset.add("a");
  }
  if (lseen.length > 20) break;
}
show("lset", lseen);

// word count: get then set on the same key, with distinct strings of equal content
const text = "the quick brown fox jumps over the lazy dog the end";
const counts = new Map<string, number>();
for (const w of text.split(" ")) counts.set(w, (counts.get(w) ?? 0) + 1);
show("counts", Array.from(counts.entries()).map((e) => e[0] + ":" + e[1]));
const seenWords = new Set<string>();
let dup = 0;
for (const w of text.split(" ")) {
  if (seenWords.has(w)) dup++;
  else seenWords.add(w);
}
console.log(dup, seenWords.size);
