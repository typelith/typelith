// queueMicrotask and promise reactions share one FIFO queue.
console.log("start");
setTimeout(() => console.log("timeout"), 0);
queueMicrotask(() => console.log("micro 1"));
Promise.resolve().then(() => {
  console.log("then 1");
  queueMicrotask(() => console.log("micro from then"));
});
queueMicrotask(() => {
  console.log("micro 2");
  Promise.resolve().then(() => console.log("then from micro"));
});
console.log("end");
