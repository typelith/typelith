// Static field initializers of a class declared in a function run when the declaration is evaluated.
function boom(): number {
  throw new Error("boom");
}
function never(): number {
  class D {
    static a = boom();
  }
  return D.a;
}
function counter(): number {
  class C {
    static n = 10;
    static inc(): number { return ++C.n; }
  }
  return C.inc();
}
console.log("start", typeof never);
console.log(counter(), counter());
try { never(); } catch (e) { console.log("caught", (e as Error).message); }
