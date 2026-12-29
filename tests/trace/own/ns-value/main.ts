// A namespace import used as a VALUE (not just `M.x`): the module namespace object is a read-only object of the
// exports (every export binding is immutable, so the snapshot equals the live bindings). Keys come out
// sorted as in ES.
import * as M from "./m.js";

console.log(Object.keys(M));
console.log("zeta" in M, "nope" in M);

function total(ns: { zeta: number; twice(n: number): number }): number {
  return ns.twice(ns.zeta);
}
console.log(total(M));
const same = M;
console.log(same.alpha, same === M);
console.log(new M.Box(4).v);
const g = M.twice;
console.log(g(8), [M.twice, g].map((h) => h(2)));
// The namespace object is read-only: writes through a cast throw TypeError (strict code).
try {
  (M as unknown as { zeta: number }).zeta = 9;
  console.log("written");
} catch (e) {
  console.log(e instanceof TypeError);
}
console.log(M.zeta);
