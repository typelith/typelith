// Generators across switch / continue / nested finally, generator methods, sent values, yield in async loops.
function* gen(label: string, n = 3): Generator<string, number, unknown> {
  let count = 0;
  try {
    for (let i = 0; i < n; i++) {
      switch (i % 3) {
        case 0:
          yield `${label}:zero${i}`;
          break;
        case 1: {
          const fns: (() => number)[] = [];
          fns.push(() => i * 100);
          yield `${label}:one${fns[0]!()}`;
          continue;
        }
        default:
          yield `${label}:other${i}`;
      }
      count++;
    }
  } finally {
    console.log(`${label} finally, count=${count}`);
  }
  return count;
}
const g = gen("A", 5);
let r = g.next();
while (!r.done) {
  console.log(r.value);
  r = g.next();
}
console.log("returned", r.value);

class Counter {
  private n = 0;
  *ticks(k: number): Generator<number> {
    while (k-- > 0) yield ++this.n;
  }
  get total(): number { return this.n; }
}
const c = new Counter();
console.log([...c.ticks(3)], [...c.ticks(2)], c.total);

function* nestedTry(): Generator<string, string, unknown> {
  try {
    try {
      yield "a";
      return "from-try";
    } finally {
      console.log("inner finally");
      yield "b";
    }
  } finally {
    console.log("outer finally");
  }
}
console.log([...nestedTry()]);
const nt = nestedTry();
console.log(JSON.stringify(nt.next()));
console.log(JSON.stringify(nt.return("forced")));
console.log(JSON.stringify(nt.next()));
console.log(JSON.stringify(nt.next()));

async function consume(): Promise<number> {
  let total = 0;
  for (const v of (function* (): Generator<number> { try { yield 1; yield 2; yield 3; } finally { console.log("gen closed"); } })()) {
    await null;
    total += v;
    if (v === 2) break;
  }
  for (const ch of "hé") {
    await Promise.resolve();
    console.log("char", ch);
  }
  for (const [k, v] of new Map([["x", 1]])) {
    await null;
    console.log(k, v);
  }
  return total;
}
consume().then((t) => console.log("total", t));

function* delegThrow(): Generator<number, void, unknown> {
  try {
    yield* gen2();
  } catch (e) {
    console.log("deleg caught", (e as Error).message);
  }
}
function* gen2(): Generator<number, void, unknown> {
  try {
    yield 1;
    yield 2;
  } finally {
    console.log("gen2 finally");
  }
}
const d = delegThrow();
console.log(JSON.stringify(d.next()));
console.log(JSON.stringify(d.throw(new Error("injected"))));
const d2 = delegThrow();
d2.next();
console.log(JSON.stringify(d2.return(undefined)));

function* sendBack(): Generator<number, void, number> {
  let x = 0;
  while (x < 20) {
    const got: number = yield x;
    x = got + x + 1;
  }
}
const sb = sendBack();
console.log(sb.next(0).value, sb.next(5).value, sb.next(7).value, sb.next(1).done);
const rec = (function* walk(depth: number): Generator<number> {
  yield depth;
  if (depth < 3) yield* walk(depth + 1);
})(0);
console.log([...rec]);
function* yieldInExpr(): Generator<number, number, number> {
  const a = (yield 1) + (yield 2) * 10;
  return a;
}
const ye = yieldInExpr();
ye.next(); ye.next(3);
console.log(JSON.stringify(ye.next(4)));
let running: Generator<number> | null = null;
running = (function* (): Generator<number> { try { running!.next(); } catch (e) { console.log((e as Error).message); } yield 1; })();
running.next();
