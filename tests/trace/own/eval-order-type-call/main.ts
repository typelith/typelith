// a.ts only does `import type { Foo } from "./foo.js"` and calls x.bar() in a function body; t5 types the method call to the declaration in foo.ts
// (synthetic import foo.ts#Foo.bar), which is only a definition reachability edge, not a module request. Node 26.12.1: main requests a then foo, so a is evaluated before foo.
// If the synthetic import entered the evaluation order, a would gain an out edge to foo and foo would be evaluated before a.
import { f } from "./a.js";
import { Foo } from "./foo.js";

console.log("main evaluated", f(new Foo()));
