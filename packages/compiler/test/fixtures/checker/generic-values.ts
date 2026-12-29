const pair = <A, B>(a: A, b: B): { a: A; b: B } => ({ a, b });
const first = function <T>(xs: T[]): T {
  return xs[0] as T;
};
const tools = {
  wrap<T>(v: T): T[] {
    return [v];
  },
};
function outer(): string {
  function inner<T>(v: T): T {
    return v;
  }
  const loc = <U>(u: U): U => u;
  return inner("x") + loc("y");
}
class Box<T> {
  constructor(public v: T) {}
}
const p = pair(1, "two");
const b = new Box(true);
console.log(p.a, p.b, first([3, 4]), tools.wrap(5).length, outer(), b.v);
