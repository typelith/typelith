// Class static {} blocks run at class definition, in source order with the static field initializers; `this` is the class.
const log: string[] = [];
class A {
  static x = 1;
  static {
    A.x += 10;
    log.push("block1 " + this.x);
  }
  static y = A.x * 2;
  static fns: (() => number)[] = [];
  static {
    let k = 0;
    for (let i = 0; i < 3; i++) {
      k += i;
      this.fns.push(() => i * 100 + k);
    }
    log.push("block2 " + k);
    function helper(n: number): number { return n + A.y; }
    log.push("helper " + helper(1));
  }
  static get z(): number { return this.y + 1; }
}
class B extends A {
  static w: number;
  static { B.w = B.z * 2; log.push("B " + B.w + " " + this.y); }
}
const C = class {
  static q = 5;
  static { log.push("C " + this.q); }
};
console.log(log.join("\n"));
console.log(A.y, B.w, A.fns.map((f) => f()).join(","), C.q);
