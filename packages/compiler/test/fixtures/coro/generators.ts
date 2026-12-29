// generators: next(v), throw(), return() runs finally, yield*, for-of to completion
function* g(n: number): Generator<number, string, number | undefined> {
  try {
    for (let i = 0; i < n; i++) {
      const got = yield i;
      if (got !== undefined) console.log("got", got);
    }
  } catch (e) {
    console.log("gen caught", e);
    yield -1;
  } finally {
    console.log("gen finally");
  }
  return "end";
}

const it = g(3);
let r = it.next();
console.log(r.value, r.done);
r = it.next(42);
console.log(r.value, r.done);
r = it.throw("x");
console.log(r.value, r.done);
r = it.next();
console.log(r.value, r.done);
r = it.next();
console.log(r.value, r.done);

const it2 = g(5);
console.log(it2.next().value);
const r2 = it2.return("early");
console.log(r2.value, r2.done);

for (const x of g(2)) console.log("for", x);

function* inner(): Generator<number, string, unknown> {
  yield 1;
  yield 2;
  return "inner done";
}

function* outer(): Generator<number, void, unknown> {
  const v = yield* inner();
  console.log("delegate result", v);
  yield 3;
}

for (const x of outer()) console.log("outer", x);

function* fib(): Generator<number, void, unknown> {
  let a = 0;
  let b = 1;
  for (;;) {
    yield a;
    const t = a + b;
    a = b;
    b = t;
  }
}

const f = fib();
for (let i = 0; i < 8; i++) console.log("fib", f.next().value);
