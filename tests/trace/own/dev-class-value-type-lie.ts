// @deviation: #23 — `new v()` through a value that is a plain function only by a type lie calls the function
// A class value is the function value of the class's construct entry, and `new v(...)` invokes it: a plain
// function passed off as a constructor type (`as unknown as new () => T`) is called with `this` undefined and its result
// is checked against T. JS throws a TypeError for an arrow function ("not a constructor") and constructs a fresh object
// for a `function` declaration.
class A {
  constructor(public n: number) {}
}
const real: new (n: number) => A = A;
console.log(new real(1).n);
const lie = ((n: number) => new A(n * 10)) as unknown as new (n: number) => A;
try {
  console.log(new lie(2).n);
} catch (e) {
  console.log("threw", e instanceof TypeError);
}
