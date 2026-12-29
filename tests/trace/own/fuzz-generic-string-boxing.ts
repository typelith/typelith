// The fuzzer's Box<T>.all must make the T -> unknown boundary explicit (TSS1042).
class Box<T> {
  items: T[] = [];
  constructor(first: T) { this.items.push(first); }
  set(v: T): void { this.items.push(v); }
  all(): string {
    return this.items.map((x: T): string => String(x as unknown)).join(",");
  }
}
const numbers = new Box<number>(3);
numbers.set(-0);
numbers.set(NaN);
console.log(numbers.all());
const strings = new Box<string>("a");
strings.set("");
console.log(strings.all());
const booleans = new Box<boolean>(true);
booleans.set(false);
console.log(booleans.all());
