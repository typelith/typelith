// A class that is imported through a module cycle cannot be used before its module has run: not constructed, not named, and not through
// a static member or a re-export. Afterwards the same code works.
import { A } from "./a.js";
import "./extends-early.js";
console.log("main", A.s, new A().v);
