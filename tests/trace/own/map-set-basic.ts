// Set: add/has/delete/size, insertion order and iteration.
const s = new Set<string>();
s.add("b").add("a").add("c").add("a");
console.log(s.size, s.has("a"), s.has("z"));
let order = "";
for (const v of s.values()) order += v;
console.log(order);
s.forEach((v) => console.log("item", v));
const nums = new Set<number>();
for (const n of [3, 1, 4, 1, 5, 9, 2, 6, 5, 3, 5]) nums.add(n);
let ns = "";
for (const n of nums.values()) ns += `${n} `;
console.log(nums.size, ns);
function intersect(a: Set<number>, b: Set<number>): number[] {
  const out: number[] = [];
  a.forEach((x) => {
    if (b.has(x)) out.push(x);
  });
  return out;
}
const evens = new Set<number>();
for (let i = 0; i < 10; i += 2) evens.add(i);
console.log(intersect(nums, evens).join(","));
const objs = new Set<object>();
const o = {};
objs.add(o);
objs.add(o);
objs.add({});
console.log(objs.size, objs.has(o));
