// Private-name brand checks (#x in o) and reading #x through a mistyped value.
class A {
  #x = 1;
  static has(o: unknown): boolean { return typeof o === "object" && o !== null && #x in o; }
  static read(o: A): number { return o.#x; }
}
class B extends A {}
console.log(A.has(new A()), A.has(new B()), A.has({}), A.has([]));
try {
  console.log(A.read({} as unknown as A));
} catch (e) {
  console.log("brand", e instanceof TypeError);
}
// a private method is there only once `super()` has returned
class Base { constructor() { this.hook(); } hook(): void {} }
class Late extends Base {
  #m(): number { return 1; }
  override hook(): void {
    console.log("in ctor", #m in this);
    try { console.log(this.#m()); } catch (e) { console.log("not yet", e instanceof TypeError); }
  }
  has(): boolean { return #m in this && this.#m() === 1; }
}
console.log(new Late().has());
