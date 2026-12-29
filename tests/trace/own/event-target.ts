// EventTarget / Event / CustomEvent.
const t = new EventTarget();
const log: string[] = [];
const onPing = (e: Event): void => {
  log.push(`ping ${e.type} ${e.target === t} ${e.currentTarget === t} ${e.eventPhase}`);
};
t.addEventListener("ping", onPing);
t.addEventListener("ping", onPing); // duplicate: ignored
const onCap = (e: Event): void => { log.push("capture " + e.type); };
t.addEventListener("ping", onCap, true);
t.addEventListener("ping", onCap, { capture: true }); // duplicate: ignored
t.addEventListener("ping", (e) => log.push("once " + e.type), { once: true });
const obj = { count: 0, handleEvent(e: Event): void { this.count++; log.push("obj " + e.type); } };
t.addEventListener("ping", obj);
console.log(t.dispatchEvent(new Event("ping")));
console.log(t.dispatchEvent(new Event("ping")));
console.log(log.join("\n"));
log.length = 0;
t.removeEventListener("ping", onPing);
t.removeEventListener("ping", onCap); // capture differs: nothing removed
t.removeEventListener("ping", onCap, { capture: true });
t.removeEventListener("ping", obj);
console.log(t.dispatchEvent(new Event("ping")), log.length, obj.count);

// cancelation, passive, stopImmediatePropagation
const c = new EventTarget();
c.addEventListener("go", (e) => { e.preventDefault(); log.push("passive tried " + e.defaultPrevented); }, { passive: true });
c.addEventListener("go", (e) => { e.preventDefault(); log.push("prevented " + e.defaultPrevented); });
c.addEventListener("go", (e) => { e.stopImmediatePropagation(); log.push("stop"); });
c.addEventListener("go", () => log.push("never"));
const ev = new Event("go", { cancelable: true });
console.log(c.dispatchEvent(ev), ev.defaultPrevented, ev.returnValue, ev.eventPhase, ev.currentTarget, ev.target === c);
const ev2 = new Event("go");
console.log(c.dispatchEvent(ev2), ev2.defaultPrevented, ev2.cancelable, ev2.bubbles);
console.log(log.join("\n"));
log.length = 0;

// signal removes the listener
const ac = new AbortController();
const s = new EventTarget();
s.addEventListener("x", () => log.push("x seen"), { signal: ac.signal });
s.dispatchEvent(new Event("x"));
ac.abort();
s.dispatchEvent(new Event("x"));
s.addEventListener("x", () => log.push("after abort"), { signal: ac.signal });
s.dispatchEvent(new Event("x"));
console.log(log.join("\n"));
log.length = 0;

// CustomEvent and subclasses
class Counter extends EventTarget {
  n = 0;
  inc(): void {
    this.n++;
    this.dispatchEvent(new CustomEvent<number>("changed", { detail: this.n }));
  }
}
class NamedEvent extends Event {
  readonly who: string;
  constructor(who: string) { super("named"); this.who = who; }
}
const k = new Counter();
k.addEventListener("changed", (e) => log.push("changed " + String((e as CustomEvent<number>).detail)));
k.addEventListener("named", (e) => log.push("named " + (e as NamedEvent).who + " " + (e instanceof NamedEvent)));
k.inc();
k.inc();
k.dispatchEvent(new NamedEvent("bob"));
const plain = new CustomEvent("p");
console.log(plain.detail, plain instanceof Event, k instanceof EventTarget);
console.log(log.join("\n"));
log.length = 0;

// removal during dispatch
const r = new EventTarget();
const second = (): void => { log.push("second"); };
r.addEventListener("y", () => { log.push("first"); r.removeEventListener("y", second); });
r.addEventListener("y", second);
r.dispatchEvent(new Event("y"));
r.addEventListener("y", second);
r.dispatchEvent(new Event("y"));
console.log(log.join("\n"));
console.log(Event.AT_TARGET, Event.NONE, new Event("z").composedPath().length);
