// A rejection handled later in the same microtask drain is not reported.
const p = Promise.reject(new Error("handled in time"));
Promise.resolve()
  .then(() => undefined)
  .then(() => {
    p.catch((e: unknown) => console.log("caught:", (e as Error).message));
  });
Promise.reject(42).catch((v: unknown) => console.log("non-error reason", v));
console.log("sync done");
