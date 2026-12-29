// Suspension in binding defaults is conditional and resumes before the next binding.
function* bindings(): Generator<number, void, number> {
  const [a = yield 1, b = yield a + 1, c = yield 99] = [undefined, undefined, 5];
  console.log("array", a, b, c);
  const { x = yield b + 1, y: z = yield 98, ...rest } = { x: undefined, y: 6, q: 7 };
  console.log("object", x, z, rest.q);
  const [[n = yield x + 1], ...tail] = [[undefined], [8]];
  console.log("nested", n, tail[0]![0]);
}
const g = bindings();
console.log(JSON.stringify(g.next()));
console.log(JSON.stringify(g.next(10)));
console.log(JSON.stringify(g.next(20)));
console.log(JSON.stringify(g.next(30)));
console.log(JSON.stringify(g.next(40)));

async function defaults(): Promise<void> {
  const [a = await Promise.resolve(11), b = await fail()] = [undefined, 12];
  const { x = await Promise.resolve(a + b) } = { x: undefined };
  const [[n = await Promise.resolve(x + 1)]] = [[undefined]];
  console.log("await", a, b, x, n);
  const [v = await Promise.resolve(13), w] = source();
  console.log("await iterable", v, w);
  for (const [v = await Promise.resolve(14)] of [[undefined], [15]]) console.log("await loop", v);
}
async function fail(): Promise<number> { throw new Error("default must be skipped"); }
async function main(): Promise<void> { await defaults(); await rejectedBinding(); }

function* source(): Generator<number | undefined> {
  try {
    console.log("step 1");
    yield undefined;
    console.log("step 2");
    yield 9;
    console.log("step 3");
    yield 10;
  } finally { console.log("close"); }
}
function* iterableBinding(): Generator<number, void, number> {
  const [a = yield 2, b] = source();
  console.log("iterable", a, b);
}
const complete = iterableBinding();
console.log(JSON.stringify(complete.next()));
console.log(JSON.stringify(complete.next(21)));
const returned = iterableBinding();
console.log(JSON.stringify(returned.next()));
console.log(JSON.stringify(returned.return()));
const thrown = iterableBinding();
console.log(JSON.stringify(thrown.next()));
try { thrown.throw(new Error("stop")); } catch { console.log("caught"); }

async function rejectedBinding(): Promise<void> {
  try {
    const [a = await fail()] = source();
    console.log("unreachable", a);
  } catch { console.log("rejected"); }
}

function* loops(): Generator<number, void, number> {
  for (const [v = yield 3] of [[undefined], [4]]) console.log("loop", v);
  for (const [v = yield 4] = [undefined]; v < 0;) console.log("unreachable", v);
  const [, a = yield 5, ...tail] = [1, undefined, 3, 4];
  console.log("rest", a, tail.join());
  const [b = yield 6, c = yield b + 1] = [] as (number | undefined)[];
  console.log("exhausted", b, c);
}
const l = loops();
console.log(JSON.stringify(l.next()));
console.log(JSON.stringify(l.next(31)));
console.log(JSON.stringify(l.next(41)));
console.log(JSON.stringify(l.next(51)));
console.log(JSON.stringify(l.next(61)));
console.log(JSON.stringify(l.next(71)));
main();
