// @deviation: #72 — timers that are overdue run in the order of their times; Node runs all of one duration first
function busy(ms: number): void {
  const start = Date.now();
  while (Date.now() - start < ms);
}
setTimeout(() => console.log("1 ms"), 1);
setTimeout(() => console.log("5 ms"), 5);
busy(10);
// Node: this one before "5 ms".
setTimeout(() => console.log("1 ms, set later"), 1);
setTimeout(() => console.log("1 ms, set last"), 1);
busy(10);
