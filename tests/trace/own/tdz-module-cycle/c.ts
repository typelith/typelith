// initialized second: b is, a is not yet. The callbacks b stored run here and reading a.K throws ReferenceError.
import { runHooks, report } from "./b.js";
import { readX } from "./a.js";

runHooks("c: hook");
report("c: readX before", () => readX());
export const X = 42;
report("c: readX after", () => readX());
export function cX(): number { return X * 2; }
