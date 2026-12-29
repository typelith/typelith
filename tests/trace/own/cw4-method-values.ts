class Base {
  n = 3;
  method(x: number): number { return this.n + x; }
}
class Child extends Base {
  override method(x: number): number { return 10 + super.method?.(x); }
}
console.log(new Child().method(4));
let reads = 0;
const object = {
  n: 5,
  get method(): (this: { n: number }, x: number) => number {
    reads++;
    return function (this: { n: number }, x: number): number { return this.n + x; };
  },
};
console.log(object.method?.(2), reads);
const values = [1, 2];
const join = values.join;
console.log(join === values.join, join.call([3, 4], ":"));
