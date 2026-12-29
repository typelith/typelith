// Optional chains / calls on values that are never nullish (super members, functions, intersections).
class Base { method(): string { return "base"; } }
class Foo extends Base { override method(): string { return "foo>" + super.method?.(); } }
console.log(new Foo().method());
function fn(a: number, b: number, c = 0): number { return a + b + c; }
console.log(fn?.(10, 20), String?.(42), fn?.(...[10, 20, 40] as const));
const o = { f: (x: number): number => x * 2 };
console.log(o?.f(3), o.f?.(4));
type A = number[] & { tag: string };
function mk(): A | undefined { return undefined; }
const a: A | undefined = mk();
let x = 1;
a?.[++x];
console.log(x, a?.tag);
