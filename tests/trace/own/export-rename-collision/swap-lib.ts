// public export names that equal other local declarations: `A` exports the local B and vice versa.
class A {
  m(v: number): string { return "A" + v; }
  static s(): string { return "sA"; }
}
class B {
  m(v: number): string { return "B" + v; }
  static s(): string { return "sB"; }
}
export { B as A, A as B };

function f(): number { return 1; }
function g(): number { return 2; }
export { g as f, f as g };
export function localF(): number { return f() * 10 + g(); }

const one = "one";
const two = "two";
export { two as one, one as two };

class Hidden { m(): string { return "hidden"; } }
class Shown { m(): string { return "shown"; } }
export { Shown as Hidden };
export function hid(): string { return new Hidden().m(); }

// common idiom: the internal create and the public create are not the same function
function create(): string { return "internal"; }
function createPublic(): string { return "public(" + create() + ")"; }
export { createPublic as create };

// references inside the module still mean the local declarations
export function localNames(): string { return [new A().m(0), new B().m(0), A.s(), B.s(), one, two].join(); }
