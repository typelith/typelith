// A class cannot extend a class of a module that has not run yet.
import { Base } from "./base.js";
console.log("not reached", new Base().b);
