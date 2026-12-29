// A module may export another module's namespace object; the outer namespace object holds that same object.
import * as all from "./barrel.js";
import * as outer from "./outer.js";
import * as leaf from "./leaf.js";
import { N } from "./barrel.js";

console.log(Object.keys(all).join(), all.N.v, all.N.twice(4));
const o = all;
if (!o.N.isBarrel(o)) throw new Error("cyclic namespace identity");
console.log(o.N.v, o.again === o.N, o.N === leaf, N === leaf);
console.log(Object.keys(outer).join(), outer.renamed.twice(outer.z), "N" in outer);
void import("./outer.js").then((late) => { console.log(late.N === leaf, late.renamed.v); });
