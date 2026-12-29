// A module that only re-exports (re.ts) and a re-export module with code (re2.ts) are each evaluated once; the evaluation order is the ES InnerModuleEvaluation
// post-order DFS given by the source's module requests (`import` / `export … from`): a, b, re, re2, c, main. t5 types references through re-exports
// into direct references to a.ts declarations (synthetic imports); those are only definition reachability edges and neither change the evaluation order nor evaluate any module again.
import { A, B, ns } from "./re.js";
import { C } from "./c.js";

console.log("main evaluated", new A().n, B, ns.B, C, A.count);
