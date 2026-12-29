import { f } from "./b.js";

console.log("a evaluated");
export const x = "x";

export function later(): string {
  return "later:" + f();
}
