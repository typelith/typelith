// The same computed key is own on one receiver and inherited on another.
// Presence and enumeration must never execute a getter.
let calls = 0;
class Base {
  get item(): number { calls++; return 7; }
}
class Child extends Base { other = 1; }
function probe(o: object, key: string): void {
  console.log(Reflect.has(o, key), Object.hasOwn(o, key), Object.keys(o).join(","), calls);
}
const key = ["it", "em"].join("");
const child = new Child();
probe(child, key);
console.log(Reflect.set(child, key, 2), calls);
const row: Record<string, unknown> = {};
console.log(Reflect.set(row, key, undefined));
probe(row, key);
console.log(Reflect.get<unknown>(row, key), Reflect.deleteProperty(row, key));
probe(row, key);
const own = { get item(): number { calls++; return 8; } };
probe(own, key);
console.log(Reflect.get<number>(own, key), calls);
const err = new Error();
const nameKey = ["na", "me"].join("");
console.log(Reflect.has(err, nameKey), Object.hasOwn(err, nameKey), Reflect.get<string>(err, nameKey));
