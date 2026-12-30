// The namespace object of a module is printed as one, whichever way the program got it.
import * as ns from "./values.js";
import * as nested from "./nested.js";
import * as empty from "./empty.js";
import "./cycle-a.js";

console.log(ns);
console.log(empty, [ns.zeta, ns], { a: { b: { c: ns, d: empty } } });
console.log(nested);
console.log(await import("./values.js") === ns, await import("./values.js"));
console.log({ alpha: "a", zeta: 1 });
