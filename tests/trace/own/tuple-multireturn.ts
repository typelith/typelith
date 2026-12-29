// Multi-value returns: ordered elements, forwarding, branches and reentrant calls.
let order = 0;
function mark(i: number): number { order = order * 10 + i; return i + 0.25; }
function pair(i: number): [number, string] {
  if (i < 0) return [mark(1), "negative"];
  return [mark(2), "positive"];
}
function forward(i: number): [number, string] { return pair(i); }
function use(i: number): number {
  const [x, y] = forward(i);
  return x + y.length;
}
console.log(use(-1), use(1), order);
function triple(i: number): [number, boolean, string] { return [i * 0.5, i > 0, "slot"]; }
function loop(n: number): number {
  let sum = 0;
  for (let i = 0; i < n; i++) { const [a, b, c] = triple(i); sum += a + (b ? 1 : 0) + c.length; }
  return sum;
}
console.log(loop(10));
function inner(n: number): [number, number] { return [n + 0.5, n + 1.5]; }
function nested(n: number): number { const [x, y] = inner(n); return x + y; }
function outer(n: number): [number, number] { return [n + 0.25, nested(n)]; }
function reentrant(n: number): number { const [x, y] = outer(n); return x * y; }
console.log(reentrant(4));
// Every use below requires the ordinary array ABI, including a mixed caller.
function stored(n: number): [number, number] { return [n, n + 1]; }
const saved = stored(3); saved[0] = 10; console.log(saved[0], saved[1], saved.length);
function passed(n: number): [number, number] { return [n, 7]; }
function consume(a: [number, number]): number { a[0] += 2; return a[0] + a[1]; }
console.log(consume(passed(2)));
function indexed(n: number): [number, number] { return [n, 8]; }
const dynamic = indexed(4); const ix = order % 2; console.log(dynamic[ix]);
function identity(n: number): [number, number] { return [n, 9]; }
const one = identity(1), two = identity(1); console.log(one === two, one === one);
function spread(n: number): [number, number] { return [n, 10]; }
const copy = [...spread(5)]; console.log(copy.length, copy[0], copy[1]);
function mixed(n: number): [number, string] { return [n + 0.5, "boxed"]; }
function immediate(n: number): number { const [x, y] = mixed(n); return x + y.length; }
console.log(immediate(2), mixed(3)[0]);
function throwing(n: number): [number, number] { if (n === 0) throw "element"; return [n, 1]; }
for (let j = 0; j < 2; j++) {
  try { const [x, y] = throwing(j); console.log(x, y); } catch (e) { console.log("caught"); }
}
// Coroutine bodies may already have cached MIR when W4b plans signatures.
function inGenerator(n: number): [number, number] { return [n, n + 1]; }
function* generator(): Generator<number> { const [x, y] = inGenerator(4); yield x + y; }
console.log(generator().next().value);
async function inAsync(): Promise<number> {
  const [x, y] = inGenerator(6);
  return x + y;
}
inAsync().then(x => console.log(x));
function indirect(n: number): [number, number] { return [n, n + 2]; }
const fn = indirect;
function indirectUse(n: number): number { const [x, y] = fn(n); return x + y; }
console.log(indirectUse(2));
function variableShape(n: number): number[] { if (n < 0) return [n, 1]; return [n, 1, 2]; }
function variableUse(n: number): number { const [x, y] = variableShape(n); return x! + y!; }
console.log(variableUse(2), variableUse(-2));
function savedReturn(n: number): [number, number] { const a: [number, number] = [n, n + 1]; return a; }
function savedUse(n: number): number { const [x, y] = savedReturn(n); return x + y; }
console.log(savedUse(3));
function defaults(n: number): [number, number] { return [n, n + 1]; }
function defaultUse(n: number): number { const [x = 99, y] = defaults(n); return x + y; }
console.log(defaultUse(3));
class StaticPair { static pair(n: number): [number, number] { return [n, n + 3]; } }
function methodUse(n: number): number { const [x, y] = StaticPair.pair(n); return x + y; }
console.log(methodUse(2));
function ordered(): [number, number] { return [mark(3), mark(4)]; }
function orderedUse(): number { const [x, y] = ordered(); return x + y; }
console.log(orderedUse(), order);
