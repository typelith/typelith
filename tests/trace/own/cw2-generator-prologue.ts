let events = "";
function mark(): number { events += "default "; return 3; }
function* gen(x: number = mark()): Generator<number, void, unknown> {
  events += "body ";
  const read = () => x;
  yield read();
  x++;
  yield read();
}
const it = gen();
console.log(JSON.stringify(events));
console.log(it.next().value, it.next().value);
console.log(JSON.stringify(events));
function fail(): number { throw new Error("default"); }
async function* ag(x: number = fail()): AsyncGenerator<number> { yield x; }
try { ag(); } catch (e) { console.log(e instanceof Error); }
let outer = 8;
function* scoped(x: number = outer): Generator<number> { let outer = 9; yield x; yield outer; }
const scope = scoped();
outer = 10;
console.log(scope.next().value, scope.next().value);
