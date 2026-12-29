// A subclass that declares the same #x as its base has its own slot: each class's methods see their own #x.
class A {
  #x = 1;
  ax(): number { return this.#x; }
  setA(v: number): void { this.#x = v; }
}
class B extends A {
  #x = 2;
  bx(): number { return this.#x; }
  setB(v: number): void { this.#x = v; }
}
const b = new B();
console.log(b.ax(), b.bx());
b.setA(10);
b.setB(20);
console.log(b.ax(), b.bx());
