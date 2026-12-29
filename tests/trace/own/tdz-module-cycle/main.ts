// Module-level TDZ under cyclic imports. Initialization order b → c → a → main (main imports a, a imports c, c imports b, b imports a).
// Functions of later-initialized modules can be called through the cycle while earlier modules initialize: reading an uninitialized binding throws ReferenceError,
// whichever module the reading function is in; after everything is initialized the same calls read the values.
import { readX, readK, lazyX, sumX } from "./a.js";
import { report, runHooks, fromB } from "./b.js";
import { cX } from "./c.js";

report("main: readX", () => readX());
report("main: readK", () => readK());
report("main: fromB", () => fromB());
report("main: cX", () => cX());
report("main: lazyX", () => lazyX());
runHooks("main: hook");
report("main: sumX", () => sumX(1000));
