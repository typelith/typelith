// An array pattern stops reading at the first missing element, whatever a default does to the array then.
const xs: number[] = [];
function grow() { xs.push(10, 20); return 7; }
const [a = grow(), b = 8] = xs;
console.log(a, b, xs.length);
const ys: number[] = [];
function growY() { ys.push(1, 2, 3); return 0; }
const [c = growY(), ...tail] = ys;
console.log(c, tail.length, ys.length);
// a missing value that is there: the array is not used up
const zs: (number | undefined)[] = [undefined];
function growZ() { zs.push(5, 6); return 1; }
const [d = growZ(), e = 9, ...more] = zs;
console.log(d, e, more.join());
let f = 0, g = 0;
const ws: number[] = [];
[f = (ws.push(4, 4), 2), g = 3] = ws;
console.log(f, g);
const vs: number[] = [1];
const [, h = (vs.push(8, 8, 8), 5), , i = 6] = vs;
console.log(h, i);
const empty: number[] = [], dst = [0];
function key() { empty.push(1, 2); return 0; }
[, dst[key()] = 9] = empty;
if (dst[0] !== 9 || empty.length !== 2) throw new Error("resumed exhausted iterator");
export {};
