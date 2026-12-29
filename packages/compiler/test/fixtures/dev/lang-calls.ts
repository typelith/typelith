// Run-time operations implemented only by std: the frontend calls std's language items directly (t5-lang.ts), with no HK_INTRINSIC → M4 relay.
// Slicing and concatenation of spread / rest, iterable to array, dictionary read/write/delete, `in` with a computed key, typed array indexes, tagged templates.
const xs: number[] = [1, 2, 3];
const [head, ...tail] = xs;
const both = [0, ...xs, ...new Set([7, 8]), 9];
const copy: unknown[] = [...xs];
copy.push("s");
console.log(head, tail.join(","), both.join(","), copy.join(","), xs.slice(1).join(","));
const d: Record<string, number> = { a: 1 };
d["b"] = 2;
d.c = 3;
const key = "b";
console.log(d.a, d[key], key in d, "z" in d, delete d.a, "a" in d, Object.keys(d).join(","));
const arr = [10, 20];
const idx: number = 1;
console.log(idx in arr, 5 in arr, "length" in arr);
const u8 = new Uint8Array(3);
u8[1] = 300;
console.log(u8[1], u8[0]);
function tag(strings: TemplateStringsArray, ...vals: number[]): string {
  return strings.raw.join("|") + ":" + vals.join(",");
}
console.log(tag`a${1}b${2}c`, tag`x\ny`);
