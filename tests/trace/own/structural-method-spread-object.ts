// A method call through an interface whose value is an object literal built with spreads: the method is a function-valued
// property of that object (not a class method), so the call reads the property and calls it with the object as `this`.
interface Ctx {
  get(id: number): string;
  extra?(x: number): number;
}
function make(withExtra: boolean, tag: string): Ctx {
  return {
    get: (id: number): string => tag + id,
    ...(withExtra ? { extra: (x: number): number => x * 2 } : {}),
  };
}
function use(c: Ctx): string {
  const e = c.extra !== undefined ? c.extra(21) : -1;
  return c.get(1) + " " + c.get(2) + " " + e;
}
console.log(use(make(true, "a")));
console.log(use(make(false, "b")));
const base = { get: (id: number): string => "base" + id };
const copy: Ctx = { ...base };
console.log(copy.get(7));
