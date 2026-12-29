// Promise.then chains: values flow through, sync code runs first, handlers run as microtasks.
console.log("sync 1");
const p = Promise.resolve(1);
p.then((v) => {
  console.log("then a", v);
  return v + 1;
})
  .then((v) => {
    console.log("then b", v);
    return `s${v}`;
  })
  .then((v) => console.log("then c", v));
p.then((v) => console.log("second listener", v));
new Promise<number>((resolve) => {
  console.log("executor runs synchronously");
  resolve(10);
  resolve(20);
}).then((v) => console.log("resolved once", v));
console.log("sync 2");
