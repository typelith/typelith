// @deviation: #3 — Arrays are dense: slots added by `a.length = n` are real `undefined` elements (JS: holes, skipped by map / forEach); number[] / boolean[] cannot grow this way (TypeError)
const u: (string | undefined)[] = ["x"];
u.length = 3;
let visited: number = 0;
u.forEach((_v: string | undefined): void => {
  visited++;
});
// JS: 3 1 (forEach skips the two holes)
console.log(u.length, visited);
// JS: x,, (mapped holes stay holes); here every slot is mapped
console.log(u.map((v: string | undefined): string => (v === undefined ? "u" : v)).join());
// JS: false false (a hole is not an own property)
console.log(1 in u, 2 in u);

// The element type says `string`, the new slots hold undefined: reading one is fine (`T | undefined`), but handing
// it to a callback typed `(v: string)` is a checked conversion and throws. JS: skips the holes, visited stays 1.
const s: string[] = ["x"];
s.length = 3;
console.log(s.length, s[1] === undefined, s.join());
let r: string;
visited = 0;
try {
  s.forEach((_v: string): void => {
    visited++;
  });
  r = "completed";
} catch (e) {
  r = e instanceof TypeError ? "TypeError" : "other";
}
console.log(r, visited);

const n: number[] = [1, 2];
try {
  n.length = 4;
  r = "grew";
} catch (e) {
  r = e instanceof TypeError ? "TypeError" : "other";
}
// JS: grew 4
console.log(r, n.length);
const f: boolean[] = [true];
try {
  f.length = 2;
  r = "grew";
} catch (e) {
  r = e instanceof TypeError ? "TypeError" : "other";
}
// JS: grew 2
console.log(r, f.length);
// shrinking is the same as JS
n.length = 1;
console.log(n.length, n.join());
// a boolean[] that started as an empty literal has reference storage, which could hold the new slots: the growth is
// refused all the same, by the static element type, so the outcome does not depend on where the array was allocated
const fe: boolean[] = [];
fe.push(true);
try {
  fe.length = 3;
  r = "grew";
} catch (e) {
  r = e instanceof TypeError ? "TypeError" : "other";
}
// JS: grew 3
console.log(r, fe.length, JSON.stringify(fe));
fe.length = 0;
console.log(fe.length);
