// An exception in an event listener does not stop the dispatch; it is reported as uncaught afterwards.
const t = new EventTarget();
t.addEventListener("e", () => {
  console.log("first");
  throw new RangeError("listener failed");
});
t.addEventListener("e", () => console.log("second still runs"));
console.log("dispatch returned", t.dispatchEvent(new Event("e")));
console.log("sync code after the dispatch");
setTimeout(() => console.log("timer never runs"), 50);
