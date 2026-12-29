// Lapis regression (events / swipe-delete): the entry index.ts of a `"sideEffects": false` package only re-exports,
// the show used by main types to the declaration in control.ts and index.ts has no code to run (compiled, not evaluated). ES evaluation order still follows the source module requests
// main → index → control: control is evaluated before main (Node 26.12.1 prints show 1). If the evaluation order DFS stopped at the unevaluated index.ts,
// control could only come after main and reading show at the top of main would throw ReferenceError (Show / For of Lapis do exactly this).
import { show } from "./lib/index.js";

console.log(show(1));
