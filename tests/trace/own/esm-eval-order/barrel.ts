// A barrel's requests also run in source order: the re-exported module before the later import.
export { tail } from "./r_tail.js";
import "./c_after.js";
console.log("barrel");
