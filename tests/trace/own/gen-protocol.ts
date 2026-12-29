// Generator objects: return() / throw() per spec, finally on early exit, yield*, recursive iterables.
function* withFinally(): Generator<number, void, unknown> {
  try {
    yield 1;
    yield 2;
    yield 3;
  } finally {
    console.log("cleanup");
  }
}
for (const x of withFinally()) {
  console.log("got", x);
  if (x === 2) break;
}
const g = withFinally();
console.log(g.next().value);
console.log(JSON.stringify(g.return(undefined)));
console.log(JSON.stringify(g.next()));

function* catcher(): Generator<string, string, string> {
  let got = "";
  try {
    got = yield "first";
    console.log("received", got);
    got = yield "second";
  } catch (e) {
    console.log("caught", e instanceof Error ? e.message : String(e));
    yield "after-catch";
  }
  return "end:" + got;
}
const c = catcher();
console.log(c.next("ignored").value);
console.log(c.next("hello").value);
console.log(c.throw(new Error("boom")).value);
const last = c.next("x");
console.log(last.value, last.done);

function* inner(): Generator<number, string, unknown> {
  yield 1;
  yield 2;
  return "inner-done";
}
function* outer(): Generator<number, void, unknown> {
  const r = yield* inner();
  console.log("inner returned", r);
  yield* [10, 20];
  yield 99;
}
console.log([...outer()].join(" "));

class Tree {
  constructor(readonly value: number, readonly left: Tree | null, readonly right: Tree | null) {}
  *[Symbol.iterator](): Generator<number, void, unknown> {
    if (this.left) yield* this.left;
    yield this.value;
    if (this.right) yield* this.right;
  }
}
const t = new Tree(2, new Tree(1, null, null), new Tree(3, null, new Tree(4, null, null)));
for (const v of t) console.log("tree", v);
console.log(Array.from(t).join());

const fibs = function* (): Generator<number, never, unknown> {
  let a = 0;
  let b = 1;
  for (;;) {
    yield a;
    [a, b] = [b, a + b];
  }
};
const [f0, f1, f2, f3, ...restNone] = (function* (): Generator<number> { yield 5; yield 6; })();
console.log(f0, f1, f2, f3, restNone.length);
let n = 0;
for (const f of fibs()) {
  if (n++ > 10) break;
  console.log("fib", f);
}
const [x0, x1, x2] = fibs();
console.log(x0, x1, x2);

function* thrower(): Generator<number> {
  yield 1;
  throw new Error("gen failed");
}
try {
  for (const v of thrower()) console.log("v", v);
} catch (e) {
  console.log("outer caught", (e as Error).message);
}
const th = thrower();
th.next();
try { th.next(); } catch (e) { console.log("caught2", (e as Error).message); }
console.log(JSON.stringify(th.next()));

function* early(): Generator<number, number | void> { console.log("started"); yield 1; }
const e1 = early();
console.log(JSON.stringify(e1.return(5)));
console.log(JSON.stringify(e1.next()));
const e2 = early();
try { e2.throw(new Error("pre")); } catch (e) { console.log("pre-start throw", (e as Error).message); }

function* finYield(): Generator<number, number | void> {
  try { yield 1; } finally { yield 2; console.log("fin done"); }
}
const fy = finYield();
console.log(JSON.stringify(fy.next()));
console.log(JSON.stringify(fy.return(7)));
console.log(JSON.stringify(fy.next()));
