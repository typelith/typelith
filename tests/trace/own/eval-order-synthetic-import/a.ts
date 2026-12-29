import { X_TAG } from "./x.js";

console.log("a evaluated", X_TAG);

export class A {
  static prefix = "A<" + X_TAG + ">";
  readonly tag: string = X_TAG + "a";
}
