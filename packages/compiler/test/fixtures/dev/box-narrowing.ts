// A boxed binding read after a closure wrote it: the box read has the binding's declared type, not the checker's
// narrowing at the read site.
class A { w = 1; }
class B { w = "b"; }
function f(): string {
  let o: A | B = new A();
  const write = (): void => { o = new B(); };
  if (o instanceof A) {
    write();
    return `${o.w}`;
  }
  return "none";
}
console.log(f());
