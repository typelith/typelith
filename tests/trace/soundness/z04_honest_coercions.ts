// Honest code: passing undefined explicitly to an optional parameter (fromIndex of lastIndexOf goes through ToIntegerOrInfinity), bitwise not on an object (ToNumber),
// and the array replacer of JSON.stringify (readonly in lib, a number[] variable can be passed directly). None may trip the narrowing check or TSS1035.
const a = [1, 2, 1];
console.log(a.lastIndexOf(2, undefined), a.lastIndexOf(1, undefined), a.lastIndexOf(1));

console.log(~({}), ~(+"7"));
const keys: number[] = [1];
console.log(JSON.stringify({ 1: "a", 2: "b" }, keys));

const calls: number[] = [];
class Operand {
  readonly n: number;
  constructor(n: number) { this.n = n; }
  valueOf(): number { calls.push(this.n); return this.n; }
}
const left = new Operand(3), right = new Operand(8);
console.log(left < right, right <= left, left >= right, right > left, calls.join(","));
console.log(+left, -right, ~left);
const earlier = new Date(1), later = new Date(2);
console.log(earlier < later, earlier > later, earlier <= later, later >= earlier);
