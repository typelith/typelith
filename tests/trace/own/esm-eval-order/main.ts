// Modules evaluate in ES order, a post-order DFS over each module's import /
// export-from declarations in source order, not in module-key order. Every file name here sorts against its import order.
import "./z.js";
import "./a.js";
import { b } from "./m_b.js";
import { a } from "./m_a.js";
import { tail } from "./barrel.js";

console.log("main", b, a, tail);
