// super.m() inside arrow functions and async methods (CALL_SUPER2 with the captured this).
class A {
  greet(x: string): string { return "A:" + x; }
  async later(): Promise<string> { return "later"; }
}
class B extends A {
  override greet(x: string): string {
    const f = (): string => super.greet(x + "!");
    return "B(" + f() + ")";
  }
  run(): string[] {
    return ["p", "q"].map((s) => super.greet(s));
  }
  override async later(): Promise<string> {
    await null;
    const g = (): Promise<string> => super.later();
    return "B+" + (await g()) + "+" + (await super.later());
  }
}
const b = new B();
console.log(b.greet("hi"), b.run());
b.later().then((v) => console.log(v));
