// Object types that primitives are assignable to: their values
// may be numbers, booleans, strings or bigints at run time, so they are represented as tagged values (REP_VALUE) and
// the checked conversions admit exactly the primitives the checker says are assignable. `Boolean.prototype.toString` /
// `valueOf` are declared and implemented too (they make weak types such as `{ a?: number }` reject booleans, as in TS).
// Member calls on primitive receivers through such types are stage 2 and not exercised here; bigint values are not in
// the dev back end yet (HK_LIT_BIGINT), so the bigint bit of the mask is covered by the front-end test only.
type Showable = { toString(): string };
interface Fixed {
  toFixed(digits?: number): string;
}
interface Lengthy {
  readonly length: number;
}

function show(x: Showable): string {
  return `${String(x)}/${typeof x}`;
}
console.log(show(42), show(true), show("s"), show({ toString: () => "obj" }), show([1, 2]));

const xs: Showable[] = [1.5, "a", false, { toString: () => "o" }];
console.log(xs.map((x) => String(x)).join(","), xs.length, typeof xs[0], typeof xs[2]);

const maybe: Showable | null = Math.random() < 2 ? 3 : null;
console.log(maybe === null ? "null" : String(maybe), maybe === 3);

const n: Fixed = 3.14159;
console.log(String(n), typeof n, n === 3.14159);

function len(x: Lengthy): number {
  return x.length;
}
console.log(len("abcd"), len([1, 2, 3]), len({ length: 9 }));

function describe(o: Object): string {
  return typeof o;
}
console.log(describe(1), describe("s"), describe(false), describe({}), describe([]), describe(() => 0));

class Box {
  value: Showable;
  constructor(v: Showable) { this.value = v; }
}
const boxes = [new Box(1), new Box("two"), new Box(true)];
console.log(boxes.map((b) => `${String(b.value)}:${typeof b.value}`).join(" "));

function first<T>(items: readonly T[]): T | undefined {
  return items[0];
}
const f: Showable | undefined = first<Showable>([5, "x"]);
console.log(String(f), typeof f);

const viaUnknown: unknown = 12;
const back = viaUnknown as Showable;
console.log(String(back), typeof back);

const t = true;
console.log(t.toString(), false.toString(), t.valueOf() === true, `${t}`);
