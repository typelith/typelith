// yield* in async generators (the agDelegate* protocol of std async-iter.ts): yields the inner value (not awaited again), the inner completion value is the value of yield*,
// resuming with return(v) / throw(e) forwards to the inner one (whose finally / catch runs). The member names of user-written async iterators (`[Symbol.asyncIterator]`) etc.
// match std in the frontend
async function* inner(): AsyncGenerator<number, string, unknown> {
  try {
    yield 1;
    yield 2;
  } catch (e) {
    console.log("inner caught", e);
    yield 20;
  } finally {
    console.log("inner finally");
  }
  return "inner done";
}

async function* outer(): AsyncGenerator<number, string, unknown> {
  const r = yield* inner();
  console.log("delegate result", r);
  yield 3;
  return "outer done";
}

async function main(): Promise<void> {
  const o = outer();
  for (let r = await o.next(); !r.done; r = await o.next()) console.log("got", r.value);
  const g = outer();
  console.log((await g.next()).value);
  const rr = await g.return("early");
  console.log("returned", rr.value, rr.done);
  const h = outer();
  await h.next();
  const t = await h.throw("boom");
  console.log("after throw", t.value, t.done);
  console.log((await h.next()).value);
}

main().then(() => console.log("end"));
