import { later } from "./a.js";
export { f } from "./c.js";

console.log("b evaluated");

export function run(): string {
  return later();
}
