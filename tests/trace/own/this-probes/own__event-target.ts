// The dynamic-`this` probes split out of event-target.ts (a listener with a `this: EventTarget` parameter);
const t = new EventTarget();
const log: string[] = [];
function onPing(this: EventTarget, e: Event): void {
  log.push(`ping ${e.type} ${e.target === t} ${e.currentTarget === t} ${e.eventPhase} ${this === t}`);
}
t.addEventListener("ping", onPing);
console.log(t.dispatchEvent(new Event("ping")));
console.log(log.join("\n"));
export {};
