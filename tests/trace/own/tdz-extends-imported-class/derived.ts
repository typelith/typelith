import { Base } from "./base.js";
console.log("derived runs first");
export class Derived extends Base { d = 2; }
console.log("not reached");
