// In a `"sideEffects": false` package an initializer that assigns another binding is never dropped, and the writes of
// a t6-lowered module-body `let` are one group.
import { size } from "./lib/table.js";
import { total, trail } from "./lib/local.js";

console.log(size());
console.log(total, trail());
