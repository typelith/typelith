// The methods of Object.prototype, by their names and read through a value.
class Point { x = 1; get double(): number { return 2; } move(): void {} toString(): string { return "point"; } }
const P = (Object as unknown as { prototype: Record<string, (...args: unknown[]) => unknown> }).prototype;
const values: [string, unknown][] = [["plain", { a: 1 }], ["array", [7]], ["class", new Point()], ["text", "ab"], ["number", 1], ["date", new Date(0)], ["error", new Error("e")], ["parsed", JSON.parse('{"a":null}')]];
for (const [name, v] of values) {
  const row: unknown[] = [name];
  for (const key of ["a", "0", "length", "x", "double", "move", "message", 0]) {
    row.push(P.propertyIsEnumerable!.call(v, key), Object.prototype.propertyIsEnumerable.call(v, key));
  }
  console.log(...row);
}
for (const nothing of [null, undefined]) {
  for (const name of ["propertyIsEnumerable", "hasOwnProperty", "valueOf", "toLocaleString"]) {
    try { console.log(name, P[name]!.call(nothing, "a")); } catch (e) { console.log(name, (e as Error).name); }
  }
}
const object = { a: 1 };
console.log(P.valueOf!.call(object) === object, Object.prototype.valueOf.call(object) === object);
console.log(P.toLocaleString!.call(object), P.toLocaleString!.call(new Point()), Object.prototype.toLocaleString.call([1, 2]));
