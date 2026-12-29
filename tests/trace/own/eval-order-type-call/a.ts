import type { Foo } from "./foo.js";

console.log("a evaluated");

export function f(x: Foo): string {
  return x.bar();
}
