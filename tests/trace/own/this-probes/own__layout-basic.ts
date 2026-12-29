// The dynamic-`this` probes split out of layout-basic.ts (a method taken as a value and called with `.call`);
class Box<T> {
  v: T;
  constructor(v: T) {
    this.v = v;
  }
  get(): T {
    return this.v;
  }
  set(x: T): void {
    this.v = x;
  }
  get value(): T {
    return this.v;
  }
  set value(x: T) {
    this.v = x;
  }
}
const bn = new Box<number>(1.5);
const getter = bn.get;
console.log(getter.call(bn));
export {};
