// catch / finally: pass-through of values and reasons, finally callbacks returning promises.
function fail(msg: string): Promise<number> {
  return Promise.reject(new Error(msg));
}
fail("one")
  .catch((e: unknown) => {
    console.log("caught", (e as Error).message);
    return 5;
  })
  .then((v) => console.log("after catch", v));
Promise.resolve(7)
  .finally(() => console.log("finally on fulfilled"))
  .then((v) => console.log("value passes through", v));
fail("two")
  .finally(() => console.log("finally on rejected"))
  .catch((e: unknown) => console.log("reason passes through", (e as Error).message));
Promise.resolve(1)
  .finally(() => {
    throw new Error("from finally");
  })
  .catch((e: unknown) => console.log("finally throw wins", (e as Error).message));
Promise.resolve(2)
  .finally(() => new Promise<void>((r) => setTimeout(r, 5)))
  .then((v) => console.log("finally waited, value", v));
Promise.resolve(3)
  .then(undefined, () => 0)
  .then((v) => console.log("missing onFulfilled passes", v));
fail("three")
  .then((v) => v * 2)
  .then(null, (e: unknown) => console.log("missing onRejected passes", (e as Error).message));
