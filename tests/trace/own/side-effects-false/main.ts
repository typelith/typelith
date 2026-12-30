// @deviation: #66 — a module that is imported only for its effect is not evaluated in a package with "sideEffects": false; Node evaluates it
import { get } from "./registry.js";
import "./register.js";
import { value } from "./used.js";
console.log(get(), value);
