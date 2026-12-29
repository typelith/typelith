// JSON.stringify toJSON / replacer (function and array) and JSON.parse reviver.
class Money {
  constructor(public amount: number, public cur: string) {}
  toJSON(key: string): string { return `${this.amount} ${this.cur} (${key})`; }
}
const data = { price: new Money(5, "EUR"), list: [new Money(1, "USD")], plain: { toJSON: () => 42 }, n: 1 };
console.log(JSON.stringify(data));
console.log(JSON.stringify(new Money(3, "GBP")));
console.log(JSON.stringify(data, (k, v) => (typeof v === "number" ? v * 2 : v)));
console.log(JSON.stringify({ a: 1, b: [1, 2, { c: 3, d: 4 }], e: "x" }, ["a", "b", "c", 0], 2));
console.log(JSON.stringify({ a: 1, b: 2, c: { a: 5, z: 6 } }, ["c", "a"]));
console.log(JSON.stringify([1, "two", { three: 3 }], (key: string, value: unknown): unknown => {
  if (key === "") return value;
  if (typeof value === "string") return undefined;
  return value;
}));
const revived = JSON.parse<unknown>('{"a": 1, "b": {"c": 2, "d": [3, 4]}, "drop": true}', (k, v) => {
  if (k === "drop") return undefined;
  if (typeof v === "number") return v * 10;
  return v;
});
console.log(revived);
const order: string[] = [];
JSON.parse('{"x": {"y": [1, 2]}, "z": 3}', (k, v) => { order.push(k); return v; });
console.log(order.join("|"));
type Pt = { x: number; y: number };
const pt = JSON.parse<Pt>('{"x": 1, "y": 2}', (k, v) => (k === "y" ? 20 : v));
console.log(pt.x + pt.y);

