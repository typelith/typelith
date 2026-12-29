// Errors thrown in then callbacks propagate down the chain to the next rejection handler.
Promise.resolve(1)
  .then((v) => {
    throw new Error(`bad ${v}`);
  })
  .then(() => console.log("skipped"))
  .catch((e: unknown) => {
    console.log("caught", (e as Error).message);
    throw new RangeError("second");
  })
  .then(
    () => console.log("skipped too"),
    (e: unknown) => console.log("onRejected", e instanceof RangeError, (e as Error).message),
  )
  .then((v) => console.log("recovered with", v));
const p = Promise.reject(new TypeError("shared"));
p.catch((e: unknown) => console.log("first handler", (e as Error).name));
p.catch((e: unknown) => console.log("second handler", (e as Error).name));
