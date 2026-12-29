// Reading a property through a dictionary assertion of a value that is not a dictionary (setu port P-14):
// `(row as Record<string, unknown>)[key]` reads the same object's own property, as in JS. A shape object is not a
// dictionary; before the fix the conversion threw `TypeError: invalid cast`.
interface Channel { readonly id: string; readonly title: string; readonly count?: number }

function idOf<Row>(row: Row, key: string): string {
  return String((row as Record<string, unknown>)[key]);
}

function field(row: unknown, key: string): unknown {
  return (row as Record<string, unknown>)[key];
}

class Point {
  x: number;
  y: number;
  constructor(x: number, y: number) {
    this.x = x;
    this.y = y;
  }
}

const c: Channel = { id: "c1", title: "general" };
console.log(idOf(c, "id"));
console.log(idOf(c, "title"));
console.log(idOf(c, "count"));
console.log(idOf(c, "missing"));
const counted: Channel = { id: "c2", title: "random", count: 3 };
console.log(idOf(counted, "count"));

// a real dictionary through the same generic function
const dict: Record<string, string> = { id: "d1" };
console.log(idOf(dict, "id"));
console.log(idOf(dict, "nope"));

// a class instance: its data fields are own properties
console.log(idOf(new Point(1, 2), "y"));

// from unknown, an object literal, property syntax, optional chaining, and a typed value
console.log(field({ a: 1, b: "two" }, "b"));
console.log(field(c, "title"));
const viaProperty = (c as unknown as Record<string, unknown>).title;
console.log(viaProperty);
const maybe: Channel | undefined = Math.random() < 2 ? c : undefined;
console.log((maybe as Record<string, unknown> | undefined)?.["id"]);
function titleOf<Row>(row: Row): string | undefined {
  return (row as Record<string, string>)["title"];
}
console.log(titleOf(counted));
console.log(titleOf(dict));

// keys of the shape, read in a loop
const row: Channel = { id: "c3", title: "loop" };
const out: string[] = [];
for (const k of Object.keys(row)) out.push(k + "=" + idOf(row, k));
console.log(out.join(","));
