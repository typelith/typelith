// The phase constants of an event are not properties of its own.
const e = new Event("x");
console.log(Event.NONE, Event.BUBBLING_PHASE, e.eventPhase, Object.hasOwn(e, "NONE"), Object.keys(e).length);
console.log(Object.getOwnPropertyNames(e).includes("NONE"), "AT_TARGET" in { ...e });
class Named extends Event { label = "n"; }
console.log(JSON.stringify(new Named("y")), JSON.stringify(e).includes("PHASE"));
