// A function declared in one case is there for all of them.
function run(n: number): number {
  switch (n) {
    case 0: return f();
    case 1:
      function f() { return n + 7; }
      return f();
    case 2: { function f() { return -2; } return f(); }
    default: return g() + f();
      function g() { return 100; }
  }
}
console.log(run(0), run(1), run(2), run(3));
export {};
