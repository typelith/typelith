// A tuple that has grown or shrunk is not checked for its length where it is passed on, narrowed or read out of an array
type Pair = [number, number];
const grown: Pair = [1, 2];
grown.push(3);
const shrunk: Pair = [1, 2];
shrunk.pop();
const list: Pair[] = [grown, [8, 9]];

function attempt(name: string, f: () => unknown): void {
  try { console.log(name, f()); } catch (e) { console.log(name, e instanceof TypeError ? "TypeError" : e); }
}

function first() { return grown[0]; }
function size() { return grown.length as number; }
attempt("read", () => first() + size());
attempt("shrunk", () => shrunk.length as number);
function id<T>(x: T): T { return x; }
attempt("generic", () => id(grown)[1]);
attempt("generic length", () => id(grown).length as number);

const closure = (p: Pair) => p[1];
attempt("closure", () => closure(grown));
function optional(p?: Pair) { return p === undefined ? -1 : p[1]; }
attempt("narrowed", () => optional(grown));
attempt("element", () => list[0]![1]);
attempt("callback", () => list.map((p) => p[1]).join());
attempt("unchanged", () => closure([4, 5]) + optional([4, 5]) + id<Pair>([4, 5])[1] + list[1]![1]);
