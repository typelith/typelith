// A module of an import cycle may take the namespace object of a module that is still being evaluated: a property is read when it is
// asked for, and an export without a value yet throws then, not when the object is taken.
import { read, keys, later, same, classType } from "./b.js";
import * as self from "./main.js";

export function early(): string { return "function"; }
console.log(keys());
console.log(read("x"));
export const x: number = 42;
console.log(read("x"), later());
if (classType() !== "early") throw new Error("class before declaration");
export class C { n = 1; }
if (classType() !== "function") throw new Error("class after declaration");
export const z = [1, 2];
console.log(read("z"), later());
console.log(same(self), Object.keys(self).join(), JSON.stringify(self.z));
