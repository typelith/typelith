// Observe the value of compound writes and each call to the inherited accessor.
class Base {
  n: number | undefined;
  get x(): number | undefined {
    console.log("get", this.n);
    return this.n;
  }
  set x(v: number | undefined) {
    console.log("set", v);
    this.n = v;
  }
}
class Derived extends Base {
  #x: number | undefined;
  static #xStatic: number | undefined;
  run(): void {
    console.log(this.#x ??= 2, this.#x ??= 3);
    this.#x = 4;
    console.log(this.#x += 5, this.#x);
    console.log(super.x ??= 7, super.x ??= 8);
    super.x = 10;
    console.log(super.x += 2, this.n);
  }
  static runStatic(): void {
    console.log(this.#xStatic ??= 11, this.#xStatic ??= 12);
    this.#xStatic = 13;
    console.log(this.#xStatic += 3, this.#xStatic);
  }
}
new Derived().run();
Derived.runStatic();
