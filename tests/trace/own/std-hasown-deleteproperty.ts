// Object.hasOwn, Reflect.deleteProperty and console.warn: own properties of dictionaries,
// class instances (accessors and methods live on the prototype), object literals, arrays and functions; deleting the
// keys of a dictionary, and keys an object does not own. console.warn writes to stderr (not compared).
const dict: Record<string, number> = { a: 1, b: 2, c: 3 };
console.log(Object.hasOwn(dict, "a"), Object.hasOwn(dict, "z"));
console.log(Reflect.deleteProperty(dict, "a"), Object.hasOwn(dict, "a"), Object.keys(dict).join(","));
console.log(Reflect.deleteProperty(dict, "nope"), Object.keys(dict).length);

class P {
  x = 1;
  get y(): number { return 2; }
  m(): number { return this.x + 3; }
}
const p = new P();
console.log(Object.hasOwn(p, "x"), Object.hasOwn(p, "y"), Object.hasOwn(p, "m"), Object.hasOwn(p, "q"));
console.log(Reflect.deleteProperty(p, "y"), Reflect.deleteProperty(p, "m"), Reflect.deleteProperty(p, "zz"), p.y, p.m());

const lit = { k: "v", n: 2 };
console.log(Object.hasOwn(lit, "k"), Object.hasOwn(lit, "toString"));

const xs = [10, 20, 30];
console.log(Object.hasOwn(xs, 0), Object.hasOwn(xs, "2"), Object.hasOwn(xs, 5), Object.hasOwn(xs, "length"));
console.log(Reflect.deleteProperty(xs, "length"), Reflect.deleteProperty(xs, 7), xs.length);

function add(a: number, b: number): number { return a + b; }
console.log(Object.hasOwn(add, "length"), Object.hasOwn(add, "name"), Object.hasOwn(add, "call"));

const seen = new Set<string>();
for (const key of ["b", "q", "c", "q"]) {
  if (Object.hasOwn(dict, key)) continue;
  if (!seen.has(key)) {
    seen.add(key);
    console.warn("unknown key '" + key + "' ignored");
  }
}
console.log("seen", seen.size);
