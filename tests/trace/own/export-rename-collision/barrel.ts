// re-export with another rename: A goes back to the local A, C is the A that swap-lib exports (its local B).
import { f as picked } from "./swap-lib";
export { B as A, A as C, f, create as make } from "./swap-lib";
function g(): string { return "barrel-g"; }
export { picked as g, g as own };
