// %TypedArray%.from / of called through a subclass construct the subclass (`new this(length)` in the
// runtime's static methods). Needs the frontend to resolve the static `this` to the class the method is
// called through, including in `new this(...)` (fuzz F3 plus newExpr); not in expected-pass.txt until then.
const show = (v: Uint8Array | Int8Array): string => `${v.length}:${[...v].join(",")}`;

class Bytes extends Uint8Array {
  label(): string { return `bytes(${this.length})`; }
}
const a = Bytes.from([1, 2, 300]);
const b = Bytes.of(7, 8);
const c = Bytes.from({ length: 2 }, (_v: unknown, k: number) => k + 10);
console.log(a instanceof Bytes, a instanceof Uint8Array, (a as Bytes).label(), show(a));
console.log(b instanceof Bytes, (b as Bytes).label(), show(b), c instanceof Bytes, show(c));

// the constructor runs after the source is collected and before the first mapping call
class Logged extends Int8Array {
  constructor(n: number) {
    console.log("construct", n);
    super(n);
  }
}
const d = Logged.from([1, 2], (v: number, k: number): number => { console.log("map", v, k); return -v; });
console.log(d instanceof Logged, show(d));
const e = Logged.of(1, 2, 3);
console.log(e instanceof Logged, show(e));

// a constructor may allocate more than asked; less is a TypeError
class Wider extends Uint8Array {
  constructor(_n: number) { super(4); }
}
console.log(show(Wider.from([9, 9])), show(Wider.of(1)));
class Smaller extends Uint8Array {
  constructor(_n: number) { super(1); }
}
try { Smaller.from([1, 2]); } catch (err) { console.log("from", (err as Error).name); }
try { Smaller.of(1, 2); } catch (err) { console.log("of", (err as Error).name); }
console.log(show(Smaller.of(5)));

// a second level of subclassing
class Deeper extends Bytes {}
const f = Deeper.from(new Set([3, 4]));
console.log(f instanceof Deeper, f instanceof Bytes, (f as Bytes).label(), show(f));
