// Insertion order is preserved across keys(), values() and forEach.
const m = new Map<string, number>();
const keys = ["z", "a", "m", "b", "y"];
keys.forEach((k, i) => m.set(k, i));
let order = "";
for (const k of m.keys()) order += k;
console.log(order);
let vals = "";
for (const v of m.values()) vals += String(v);
console.log(vals);
m.set("a", 99);
let after = "";
m.forEach((v, k) => {
  after += `${k}=${v} `;
});
console.log(after);
m.delete("m");
m.set("m", 7);
let readd = "";
for (const k of m.keys()) readd += k;
console.log(readd);
