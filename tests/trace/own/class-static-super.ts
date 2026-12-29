// super.m() inside static methods calls the base class's static method.
class Base {
  static say(): void {
    console.log("Base");
  }
  static make(n: number): number {
    return n * 2;
  }
}
class A extends Base {
  static override say(): void {
    console.log("A");
    super.say();
  }
  static override make(n: number): number {
    return super.make(n) + 1;
  }
}
class B extends A {
  static override say(): void {
    console.log("B");
    super.say();
  }
}
A.say();
B.say();
console.log(A.make(5), B.make(1));
