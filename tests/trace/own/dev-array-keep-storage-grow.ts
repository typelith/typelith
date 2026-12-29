// @deviation: #3 — number[] / boolean[] cannot grow through `a.length = n` (TypeError, length unchanged); with array-keep-storage a copy made by slice / concat / filter … of a number[] keeps its f64 storage, so the same holds for it when the assignment's static type is number[] (JS: grows, the new slots are holes)
const a: number[] = [1, 2, 3];
a.push(4);
const c = a.slice(1);
let r: string;
try {
  c.length = 5;
  r = "grew";
} catch (e) {
  r = e instanceof TypeError ? "TypeError" : "other";
}
console.log(r, c.length, c.join(","));
// shrinking is fine
c.length = 1;
console.log(c.length, c.join(","));
const b: boolean[] = [true, false];
const bc = b.filter((x: boolean): boolean => x || !x);
try {
  bc.length = 4;
  r = "grew";
} catch (e) {
  r = e instanceof TypeError ? "TypeError" : "other";
}
console.log(r, bc.length);
