// Names the compiler makes up for its own declarations give way to the program's.
import * as N from "./leaf.js";
export const $tpl$0 = 5, $tpl$1 = 6, $ns$1 = 8;
export function $ns$0() { return 7; }
function tag(s: TemplateStringsArray, ...v: number[]) { seen.push(s); return s.join() + v.length; }
const seen: TemplateStringsArray[] = [];
for (let i = 0; i < 2; i++) console.log(tag`abc`, tag`d${i}e`);
console.log($tpl$0, $tpl$1, seen[0] === seen[2], seen[1] === seen[3], seen[0] === seen[1]);
console.log($ns$0(), $ns$1, Object.keys(N).join());
const same = N;
console.log(same === N, same.v);
function make(x: number) { let y = x; return { $cap$x: 2, $box$y: 3, get sum() { return this.$cap$x + this.$box$y + x + y; }, bump() { y++; } }; }
const made = make(3);
made.bump();
console.log(made.sum, Object.keys(made).join());
