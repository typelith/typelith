// @isolate: The dynamic-import directory case also initializes this module.
import { main as moduleMain } from "./dev-dynamic-import/module.js";

function main(): void {
  moduleMain();
}
main();
