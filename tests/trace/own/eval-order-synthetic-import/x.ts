import { A } from "./re.js";

console.log("x evaluated");
export const X_TAG = "x";

export function describe(): string {
  return A.prefix + ":" + new A().tag;
}
