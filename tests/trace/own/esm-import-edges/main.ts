// `verbatimModuleSyntax` keeps `import {} from`, `import { type T } from` and an import whose bindings are all types:
// each still evaluates its module, in source order (z_* sort after a_* but are imported first). Same order as Node.
import {} from "./z_empty.js";
import { type Z } from "./z_type.js";
import "./a_side.js";
import { type Shape, type Id } from "./a_mixed.js";
import { type R } from "./reexp.js";

const z: Z = { n: 1 };
const s: Shape = { w: 2 };
const id: Id = 3;
const r: R = "r";
console.log("main", z.n, s.w, id, r);
