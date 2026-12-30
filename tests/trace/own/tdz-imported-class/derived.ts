import { Base } from "./extends-early.js";
export function made(): string {
  class Late extends Base { c = 2; }
  const d = new Late();
  return `${d.b} ${d.c} ${d instanceof Base}`;
}
