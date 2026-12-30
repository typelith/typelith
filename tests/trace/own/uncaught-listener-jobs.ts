// What a listener throws is thrown again when the task is over, before its jobs.
const target = new EventTarget();
target.addEventListener("x", () => {
  queueMicrotask(() => console.log("job of the listener"));
  throw new Error("listener");
});
target.addEventListener("x", () => console.log("second listener"));
setTimeout(() => {
  target.dispatchEvent(new Event("x"));
  console.log("after the dispatch");
  queueMicrotask(() => console.log("job of the task"));
}, 1);
