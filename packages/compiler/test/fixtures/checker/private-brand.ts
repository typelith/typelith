// `#x in o` brand checks: a field, a method and a static-context check, through subclasses.
class A {
  #x = 1;
  #m(): number {
    return this.#x;
  }
  static has(o: unknown): boolean {
    return typeof o === "object" && o !== null && #x in o;
  }
  static isA(o: unknown): boolean {
    return o instanceof A;
  }
  hasMethod(o: object): boolean {
    return #m in o;
  }
  read(): number {
    return this.#m();
  }
}
class B extends A {}
const a = new A();
console.log(A.has(a), A.has(new B()), A.has({}), A.has([]), a.hasMethod(new B()), a.hasMethod({}), a.read(), A.isA(a));
