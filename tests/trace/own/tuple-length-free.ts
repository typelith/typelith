// TypeScript lets a tuple grow and shrink. Nothing checks its length again where the source asserts nothing: in a call through a function
// value, after narrowing, as an element, a field, a result, a member of a map. What is read is what is there.
type Pair = [number, number];
const grown: Pair = [1, 2];
grown.push(3);
const shrunk: Pair = [1, 2];
shrunk.pop();
const empty: [string, number] = ["a", 1];
(empty as unknown as unknown[]).length = 0;

const direct = (p: Pair) => p.length as number;
function optional(p?: Pair) { return p === undefined ? -1 : (p.length as number); }
function nullable(p: Pair | null) { if (!p) return -1; const [a, b] = p; return a * 10 + b; }
function either(p: Pair | string) { return typeof p === "string" ? p.length : p.reduce((a, b) => a + b, 0); }
function maybe(p: Pair | string | undefined) { return either(p!); }
function id<T>(x: T): T { return x; }
function spread(...p: Pair) { return p.length as number; }
console.log(direct(grown), direct(shrunk), optional(grown), optional(), nullable(grown), nullable(null));
console.log(either(grown), either("abc"), maybe(grown), maybe("x"), id(grown).length as number, id(shrunk)[0]);
console.log((spread as (...xs: number[]) => number)(...grown), direct.call(undefined, grown), direct.apply(undefined, [grown]), direct.bind(undefined, grown)());

const list: Pair[] = [grown, shrunk, [8, 9]];
console.log(list[0]!.length as number, list.map((p) => p.length as number).join(), list.map(direct).join(), list.filter((p) => p.length as number > 2).length);
for (const p of list) console.log(p[0], p[1] as unknown, p.length as number);
for (const [a, b] of list) console.log(a, b as unknown);
console.log(list.find((p) => p[0] === 8)!.join(), list.at(0)!.length as number, list.pop()!.length as number, list.concat([grown]).length);
console.log(list.sort((p, q) => (q.length as number) - (p.length as number)).map((p) => p.length as number).join());

const byName = new Map<string, Pair>([["g", grown], ["s", shrunk]]);
console.log(byName.get("g")!.length as number, byName.get("s")?.length as number, byName.get("no")?.length);
byName.forEach((p, k) => console.log(k, p.length as number));
const record: Record<string, Pair> = { g: grown };
console.log(record["g"]!.length as number, record["g"]?.[0]);

class Box {
  static last: Pair = grown;
  #hidden: Pair;
  constructor(public_: Pair, private_?: Pair) { this.shown = public_; this.#hidden = private_ ?? public_; }
  shown: Pair;
  get both(): Pair[] { return [this.shown, this.#hidden]; }
  set value(p: Pair) { this.shown = p; }
  take(p: Pair = grown) { return p.length as number; }
}
const box = new Box(grown, shrunk);
box.value = shrunk;
console.log(box.shown.length as number, box.both.map((p) => p.length as number).join(), box.take(), box.take(shrunk), Box.last.length as number);
interface Taker { take(p?: Pair): number; shown: Pair }
function viaInterface(t: Taker) { t.shown = grown; return [t.take(grown), t.shown.length as number].join(); }
console.log(viaInterface(box), viaInterface({ take: (p) => p!.length as number, shown: shrunk }));

function captured() { let held: Pair | undefined; const set = (p: Pair) => { held = p; }; set(grown); return () => (held ? (held.length as number) : 0); }
console.log(captured()());
function* give(): Generator<Pair, void, Pair> { const back = yield grown; console.log("sent", back.length as number); yield shrunk; }
const g = give();
const yielded = g.next();
if (yielded.done !== true) console.log(yielded.value.length as number);
g.next(grown);
type Shape = { kind: "pair"; at: Pair } | { kind: "none" };
function shape(s: Shape) { return s.kind === "pair" ? (s.at.length as number) : 0; }
console.log(shape({ kind: "pair", at: grown }), shape({ kind: "none" }));
console.log(empty.length as number, empty[0] as unknown, ((p: [string, number]) => p[1] as unknown)(empty));
function keep<T extends unknown[]>(x: T): T { return x; }
function called(f: () => Pair) { return f().length as number; }
function calledWith(f: (p: Pair) => Pair | undefined) { return f(grown)?.length as number; }
class Base { size(p: Pair): number { return p.length as number; } }
class Derived extends Base { override size(p: Pair): number { return super.size(p) * 10; } }
const sizes: Base[] = [new Base(), new Derived()];
console.log(keep(grown).length as number, keep(shrunk)[0], called(() => grown), calledWith((p) => p), sizes.map((s) => s.size(grown)).join());
const deep: { p: [Pair, string] } = { p: [grown, "x"] };
console.log(((d: { p: [Pair, string] }) => d.p[0].length as number)(deep), deep.p[0][1]);
const logged = (0 as number) > 1 ? undefined : grown;
console.log((logged ?? shrunk).length as number, (logged || shrunk).length as number);
Promise.resolve(grown).then((p) => console.log("then", p.length as number));
