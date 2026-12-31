import { total } from "./between.ts";
import { atCaller } from "lith:macro";
export { count } from "./answer.ts" with { type: "macro" };
export function renamed(a: number, b?: number): number {
  if (atCaller) return total(a, b);
  return 1000 + a + (b ?? 0);
}
