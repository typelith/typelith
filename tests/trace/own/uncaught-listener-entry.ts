// What a listener throws while the entry module runs is thrown again after the jobs of the module.
const target = new EventTarget();
target.addEventListener("x", () => {
  queueMicrotask(() => console.log("job of the listener"));
  throw new Error("listener");
});
target.dispatchEvent(new Event("x"));
console.log("after the dispatch");
queueMicrotask(() => console.log("job of the module"));
setTimeout(() => console.log("timer"), 0);
