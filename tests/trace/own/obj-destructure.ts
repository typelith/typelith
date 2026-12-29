// Object and array destructuring with defaults and renaming.
interface Cfg {
  host: string;
  port?: number;
  opts: { verbose: boolean; level: number };
}
const cfg: Cfg = { host: "example", opts: { verbose: true, level: 3 } };
const { host, port = 80, opts: { verbose, level: lvl } } = cfg;
console.log(host, port, verbose, lvl);
function area({ w, h }: { w: number; h: number }): number {
  return w * h;
}
console.log(area({ w: 3, h: 7 }));
const arr = [1, 2, 3, 4];
const [a, b, ...rest] = arr;
console.log(a, b, rest.join(","));
const [p = 10, q = 20] = [5];
console.log(p, q);
let x = 1;
let y = 2;
[x, y] = [y, x];
console.log(x, y);
for (const { host: h, opts } of [cfg, { host: "other", opts: { verbose: false, level: 0 } }]) {
  console.log(h, opts.level);
}
const pairs = [[1, 2], [3, 4]];
for (const [l, r] of pairs) console.log(l, r);
const [, second] = [7, 8, 9];
console.log(second);
