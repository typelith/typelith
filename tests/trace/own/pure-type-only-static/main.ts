// A class of a `"sideEffects": false` package appears only in types (`import type`), so its module is not evaluated (ES: no module requests it).
// Reachability includes its static fields to compile Shape (the parameter type of isNull), but that is only a compile reference: the lazy init group `Shape.count = 3` (pure-init.ts)
// becomes a root and evaluates the module only when the field is referenced at run time; otherwise the top level of shape.ts (with its console.log) must not run. Node 26.12.1 does not print "shape evaluated".
// counter.ts for contrast: the class is value-imported and `new Counter()` reads a static field at run time, so the module is evaluated and the static initializer is included.
// box.ts for contrast: Box is first referenced only by type (the parameter of use) and get() reads Box.k; the module is evaluated only when mk() runs, at which point the compile-referenced Box.k
// becomes a run-time reference.
import type { Shape } from "./lib/shape.js";
import type { Box } from "./lib/box.js";
import { Counter } from "./lib/counter.js";
import { mk } from "./lib/box.js";

function isNull(s: Shape | null): boolean {
  return s === null;
}

function use(b: Box): number {
  return b.get();
}

console.log("main", isNull(null));
console.log("count", new Counter().read(), Counter.label);
console.log("box", use(mk()));
