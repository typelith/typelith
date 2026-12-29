// In a `"sideEffects": false` package a module-level `let` written again at the
// top level keeps all its top-level writes, in source order, once the binding is used — not only the last one.
import { get } from "./lib/hits.js";
import { b, getA } from "./lib/pair.js";
import { Counter } from "./lib/counter.js";

console.log(get());
console.log(getA(), b);
console.log(Counter.n);
