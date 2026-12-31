import { count } from "./answer.ts" with { type: "macro" };
import { atCaller } from "lith:macro";
export function counted(...values: readonly unknown[]): number {
  if (atCaller) return count(...values);
  return -values.length;
}
