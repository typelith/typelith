// re.ts re-exports x.ts and then a.ts; x.ts value-imports A through re.ts (cycle re → x → re), and a.ts value-imports X_TAG from x.ts.
// Node's order: main requests re, re requests x; the re that x requests is on the stack (the first to arrive in the cycle finishes last), so x is evaluated first; then a, re, main.
// `A.prefix` / `new A()` in x.ts resolve to declarations in a.ts (t5 appends a synthetic import a.ts#A.@static.prefix for the static field read, and the canonical DefKey
// also points to a.ts): that is only a definition reachability edge, not an ES module request. If it entered the evaluation order, a would be evaluated before x and reading X_TAG would throw ReferenceError.
import { A, describe } from "./re.js";

console.log("main evaluated", describe(), new A().tag);
