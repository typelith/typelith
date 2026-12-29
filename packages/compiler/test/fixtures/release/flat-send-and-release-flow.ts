// send-spread
class Box {
  pair(a: number, b: number): number { return 100 * a + b; }
  add(a: number, b: number): number { return a + b; }
}
const box = new Box();
const pair: [number, number] = [10, 20];
console.log(new Box().pair(...pair), box.add.bind(box, 10)(20));

// private-member
class Counter {
  private count(...xs: number[]): number { return xs.length; }
  private get value(): number { return this.n; }
  private set value(x: number) { this.n = x; }
  n = 0;
  run(xs: number[]): void {
    const f = this.count;
    console.log(this.count(1), this.count(1, 2, 3), this.count(...xs), f(1, 2));
    console.log(this.value = 42, this.value);
  }
}
new Counter().run([10, 20]);

// checked-flow
class Animal {}
class Dog extends Animal { run(): string { return "dog"; } }
class Cat extends Animal { run(): number { return 7; } }
function run(a: Animal): string {
  if (a instanceof Dog) return a.run();
  return "other";
}
console.log(run(new Cat()));

// covariant-result
abstract class Label { abstract text(): string | null; }
class Empty extends Label { text(): string { return ""; } }
function truth(label: Label): boolean { return !!label.text(); }
console.log(truth(new Empty()));

interface Result { id: number; extra?: number; close?(): number; }
class PlainResult { id = 1; }
abstract class Factory { abstract make(): Result; }
class PlainFactory extends Factory { make(): PlainResult { return new PlainResult(); } }
function readExtra(factory: Factory): number | undefined { return factory.make().extra; }
function close(factory: Factory): number {
  const result = factory.make();
  return result.close ? result.close() : 42;
}
console.log(readExtra(new PlainFactory()), close(new PlainFactory()));

// literal-method-value
const object = { method(): number { return 17; } };
const values = [object];
console.log(values[0]!.method());
try {
  const f = values[1]!.method;
  console.log(f());
} catch (e) {
  console.log(e instanceof TypeError);
}
