// Only a private name has a brand, and a static one has it once its field is defined.
class Outer {
  #x = 1;
  check() {
    class Inner {
      "#x" = 2;
      has(o: object) { return #x in o; }
    }
    const i = new Inner();
    return [i.has(this), i.has(i), i["#x"]].join();
  }
}
console.log(new Outer().check());
class S {
  static x = 1;
  static early = S.has();
  static #x = 2;
  static has() { return #x in S; }
  static read() { return S.#x; }
}
console.log(S.early, S.has(), S.read());
export {};
