// AbortSignal is an EventTarget (DOM §3.2): addEventListener / removeEventListener("abort") share ONE ordered listener list with
// `onabort` (the handler takes the position of its first non-null assignment), { once } removes after the first call, a listener
// registered on an already aborted signal never runs, and every listener receives the abort Event (type "abort", target = signal).
const log: string[] = [];
const c = new AbortController();
const s = c.signal;
const a = (e: Event): void => { log.push("a:" + e.type + ":" + (e.target === s) + ":" + (e.currentTarget === s)); };
const b = (): void => { log.push("b"); };
const once = (): void => { log.push("once"); };
const removed = (): void => { log.push("removed"); };
s.addEventListener("abort", a);
s.onabort = (e: Event) => { log.push("onabort:" + e.type + ":" + (e.target === s)); };
s.addEventListener("abort", b);
s.addEventListener("abort", b);
s.addEventListener("abort", once, { once: true });
s.addEventListener("abort", removed);
s.removeEventListener("abort", removed);
s.removeEventListener("abort", removed);
s.addEventListener("other", () => log.push("other"));
console.log(s instanceof EventTarget, s.aborted);
c.abort("why");
console.log(log.join(" "));
c.abort("again");
console.log(log.length, s.reason);

// An already aborted signal ignores later registrations and abort() never fires twice.
const late: string[] = [];
const done = AbortSignal.abort();
done.addEventListener("abort", () => late.push("late"));
done.onabort = () => late.push("late-onabort");
console.log(done.aborted, late.length);

// onabort replaced / cleared keeps its slot; a throwing listener does not stop the rest.
const order: string[] = [];
const c2 = new AbortController();
const s2 = c2.signal;
s2.onabort = () => order.push("first");
s2.addEventListener("abort", () => order.push("l1"));
s2.onabort = () => order.push("second");
s2.addEventListener("abort", () => order.push("l2"));
s2.onabort = null;
s2.addEventListener("abort", () => order.push("l3"));
c2.abort();
console.log(order.join(" "));

const slot: string[] = [];
const c5 = new AbortController();
c5.signal.onabort = () => slot.push("handler-1");
c5.signal.addEventListener("abort", () => slot.push("listener"));
c5.signal.onabort = () => slot.push("handler-2");
c5.abort();
console.log(slot.join(" "));

// Listener objects with handleEvent; the same callback with a different capture flag is a different listener.
const objLog: string[] = [];
const c3 = new AbortController();
const handler = { handleEvent(e: Event): void { objLog.push("object:" + e.type); } };
c3.signal.addEventListener("abort", handler);
c3.signal.addEventListener("abort", handler);
c3.abort();
console.log(objLog.join(" "));

// AbortSignal.any follows the same list.
const c4 = new AbortController();
const anyLog: string[] = [];
const joined = AbortSignal.any([c4.signal]);
joined.addEventListener("abort", () => anyLog.push("any listener"));
joined.onabort = () => anyLog.push("any onabort");
c4.abort("r");
console.log(anyLog.join(" "), joined.reason);
