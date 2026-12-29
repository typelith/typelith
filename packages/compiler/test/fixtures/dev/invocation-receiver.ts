// Receiver lookup, optional short circuit and prefix capture must preserve evaluation order.
function receiver(this: unknown): unknown { return this; }
class Counter {
  base = 40;
  #maybe: typeof receiver | undefined = receiver;
  seesReceiver(): boolean { return this.#maybe!() === this; }
  add(n: number): number { return this.base + n; }
}
const c = new Counter();
console.log(c.seesReceiver());
let reads = 0;
function next(): Counter { reads++; return c; }
console.log(next().add?.(2), reads);
console.log(c.add.call(c, 3), c.add.apply(c, [4]), Reflect.apply(c.add, c, [5]) as number);
function total(...ns: number[]): number { return ns.reduce((a, b) => a + b, 0); }
const prefix: number[] = [1, 2];
const sum = total.bind(undefined, ...prefix);
prefix[0] = 100;
console.log(sum(), sum(3));
