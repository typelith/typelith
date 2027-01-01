// A literal `null` as the receiver reaches a function whose type does not say that it looks at `this`.
function self(this: unknown): string { return String(this); }
function count(this: unknown, ...rest: unknown[]): string { return String(this) + rest.length; }
function plain(a: number, b: number): number { return a + b; }
type Any = (...args: unknown[]) => unknown;
const held: Record<string, Any> = { self: self as unknown as Any, count: count as unknown as Any };
const given = (f: Any): void => { console.log(f.call(null), f.apply(null, []), f.apply(null, [1, 2]), f.bind(null)(), f.bind(null, 1)()); };

for (const name of ["self", "count"]) given(held[name]!);
console.log(held.self!.call(null), held.self!.call(undefined), held.self!.call(1), held.self!.apply(null, []), held.self!.bind(null)());
console.log(held.self?.call(null), (held.none ?? held.self)!.call(null), [held.self!].map(f => f.call(null)).join());
console.log(self.call(null), self.call(undefined), count.apply(null, [1]), plain.call(null, 1, 2), plain.apply(null, [3, 4]), Math.max.apply(null, [1, 5, 2]));
const arrow: Any = () => "arrow";
console.log(arrow.call(null), arrow.apply(null, []), ((a: number) => a * 2).call(null, 4));
const tag = (Object as unknown as { prototype: { toString: Any } }).prototype.toString;
console.log(tag.call(null), tag.call(undefined), tag.call([]));
let seen = 0;
const receiver = (): null => { seen++; return null; };
console.log(held.self!.call(receiver()), held.self!.call(void seen++), seen);
