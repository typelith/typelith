import { x } from "./a.js";

console.log("c evaluated", x);
const C_TAG = "c" + x;

export function f(): string {
  return "f:" + C_TAG;
}
