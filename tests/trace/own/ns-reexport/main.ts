// A namespace import re-exported by name (`import * as X; export { X }`) and used through the exporting module.
import { Inner } from "./mid.js";

function main(): void {
  console.log(Inner.bump(), Inner.bump(), Inner.counter.n);
}
main();
