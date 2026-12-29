// @deviation: R4 — EventTarget follows the DOM standard where Node 26 differs: listeners added during a dispatch are not called by it (Node calls them), re-dispatching an event that is being dispatched throws DOMException InvalidStateError (Node: a plain Error), and Event has the phase constants on instances too (Node: only on the constructor)
const log: string[] = [];
const r = new EventTarget();
let added = 0;
r.addEventListener("y", () => {
  log.push("first");
  if (added < 3) {
    added++;
    r.addEventListener("y", () => log.push("late " + String(added)));
  }
});
r.dispatchEvent(new Event("y"));
console.log(log.join(","));
log.length = 0;
r.dispatchEvent(new Event("y"));
console.log(log.join(","));

const t = new EventTarget();
const ev = new Event("z");
t.addEventListener("z", () => {
  try {
    t.dispatchEvent(ev);
  } catch (err) {
    console.log("redispatch", (err as Error).name, err instanceof DOMException);
  }
});
t.dispatchEvent(ev);
console.log(ev.NONE, ev.AT_TARGET);
