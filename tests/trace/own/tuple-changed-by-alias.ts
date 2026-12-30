// A tuple is tested where it enters the program at its type. An alias of an array type can change its length and its elements later, as
// in JavaScript, and holding it or reading it does not test it again. What is read is checked where it is used.
function grow(xs: unknown[], ...more: unknown[]): void { xs.push(...more); }

const pair: [number, number] = [1, 2];
pair.push(3);
function size(): number { return pair.length; }
function sum(): number { let s = 0; for (const x of pair) s += x; return s; }
console.log(size(), sum(), pair.join());

class Holder {
  at: [number, number] = [1, 2];
  static last: [string, number] = ["s", 0];
  size(): number { return this.at.length; }
}
const h = new Holder();
grow(h.at, 3, 4);
grow(Holder.last, 1);
console.log(h.size(), h.at[1], Holder.last.length, Holder.last[0].toUpperCase());

function local(): string {
  let t: [number, string] = [1, "a"];
  const read = (): number => t.length;
  grow(t, 5);
  const before = read();
  t = [2, "b"];
  grow(t, 6, 7);
  return `${before} ${read()} ${t[1].length}`;
}
console.log(local());

type Branded = [number, number] & { readonly kind?: "pair" };
const branded: Branded = [1, 2];
grow(branded, 3);
function brandedSize(): number { return branded.length; }
console.log(brandedSize());

const nested: { list: [number, [string, string]] } = { list: [1, ["x", "y"]] };
grow(nested.list[1], "z");
grow(nested.list, 2);
function inner(): string { return nested.list[1].join("") + nested.list.length; }
console.log(inner());

function rest(...args: [number, number]): number { return args.length; }
console.log(rest(1, 2), (rest as (...xs: number[]) => number)(1, 2, 3));

function* turns(): Generator<number, void, [number, number]> {
  const t = yield 0;
  grow(t, 9);
  yield t.length;
  yield t[2 as number]!;
}
const g = turns();
g.next();
console.log(g.next([1, 2]).value, g.next([0, 0]).value);

async function waits(): Promise<void> {
  const t = await Promise.resolve<[number, number]>([1, 2]);
  grow(t, 3);
  await 0;
  console.log(t.length, t[0] + t[1]);
}

// Shorter than its type says: the missing element is undefined, and using it as a number is a TypeError here
const short: [number, number] = [1, 2];
(short as number[]).length = 1;
function second(): unknown { return short[1]; }
function added(): number { return short[1] + 1; }
console.log(short.length as number, second());
probe("missing element", NaN, () => added());

// An array of strings where the types promise two numbers, at every way in
function claims<T>(x: unknown): x is T { return x !== 0; }
function probe(name: string, node: unknown, f: () => unknown): void {
  let right: boolean;
  try { right = Object.is(f(), node); } catch (e) { right = e instanceof TypeError; }
  console.log(name, right);
}
type Pair = [number, number];
const strings: unknown = ["3", "4"];
const one: unknown = [3];
const product = (p: Pair): number => p[0] * p[1];
function ways(value: unknown, node: unknown): void {
  probe("as", node, () => product(value as Pair));
  probe("predicate", node, () => claims<Pair>(value) ? product(value) : 0);
  probe("parameter of a closure", node, () => (product as (p: unknown) => number)(value));
  probe("result of a closure", node, () => product((((): unknown => value) as () => Pair)()));
  probe("element", node, () => { const xs: Pair[] = []; grow(xs, value); for (const p of xs) return product(p); return 0; });
  probe("field", node, () => { const o: { p: Pair } = { p: [1, 2] }; (o as { p: unknown }).p = value; return product(o.p); });
  probe("rest", node, () => { const f = (...p: Pair): number => product(p); return (f as (...xs: unknown[]) => number)(...(value as unknown[])); });
  probe("destructured", node, () => { const xs: Pair[] = []; grow(xs, value); let r = 0; for (const [a, b] of xs) r = a * b; return r; });
}
ways(strings, 12);
ways(one, NaN);
// The same object as numbers in unboxed storage
const numbers: number[] = [3, 4];
ways(numbers, 12);
numbers.push(5);
console.log(numbers.length);

async function awaited(): Promise<void> {
  for (const [value, node] of [[strings, 12], [one, NaN]] as const) {
    let right: boolean;
    try { right = Object.is(product(await (Promise.resolve(value) as Promise<Pair>)), node); } catch (e) { right = e instanceof TypeError; }
    console.log("await", right);
  }
}
waits().then(awaited);
