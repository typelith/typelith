import { Derived } from "./derived.js";
export class Base { b = 1; }
console.log("not reached", new Derived().d);
