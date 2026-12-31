// The own properties of an error of the system, in the order of Node, and what is shown of it.
import { readFileSync, renameSync } from "lith:fs";

for (const run of [() => readFileSync("/no/such/file"), () => renameSync("/no/such/file", "/no/such/other")]) {
  try { run(); } catch (e) {
    const error = e as Error;
    console.log(Object.keys(error).join(), JSON.stringify(error), Object.hasOwn(error, "name"), error.name, String(error));
    error.stack = "stack";
    console.log(error);
  }
}
