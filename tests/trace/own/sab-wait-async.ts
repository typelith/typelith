const sab = new SharedArrayBuffer(12);
const view = new Int32Array(sab, 4);
const alias = new Int32Array(structuredClone(sab));
const mismatch = Atomics.waitAsync(view, 0, 1, 0);
const zero = Atomics.waitAsync(view, 0, 0, -1);
console.log(mismatch.async, mismatch.value, zero.async, zero.value);
const first = Atomics.waitAsync(view, 0, 0, NaN);
const second = Atomics.waitAsync(view, 0, 0, Infinity);
console.log(first.async, second.async, Atomics.notify(alias, 0), Atomics.notify(alias, 1, 1));
if (first.async) void first.value.then((result) => {
  console.log("first", result, Atomics.notify(alias, 1), Atomics.notify(alias, 1));
});
if (second.async) void second.value.then((result) => {
  console.log("second", result);
  const timeout = Atomics.waitAsync(view, 1, 0, 5);
  if (timeout.async) void timeout.value.then((r) => {
    console.log("timeout", r, Atomics.notify(view, 1));
    clearTimeout(guard);
    // Neither an infinite nor a finite pending wait keeps the process alive.
    console.log(Atomics.waitAsync(view, 1, 0).async, Atomics.waitAsync(view, 0, 0, 60000).async);
  });
});
const guard = setTimeout(() => console.log("missed wake"), 3000);
