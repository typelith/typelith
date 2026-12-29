// a plain function as a value: every read gives the same function object
function twice(x: number): number {
  return x * 2;
}
const a: unknown = twice;
const b: unknown = twice;
console.log(a === b);
const fs: ((x: number) => number)[] = [twice, twice];
console.log(fs[0] === fs[1], fs.indexOf(twice));
const m = new Map<unknown, string>();
m.set(twice, "t");
console.log(m.get(twice));
function pick(v: unknown): string {
  switch (v) {
    case isNaN:
      return "isNaN";
    case twice:
      return "twice";
    default:
      return "other";
  }
}
console.log(pick(isNaN), pick(twice), pick(1));
