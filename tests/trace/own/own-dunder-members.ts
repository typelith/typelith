// The members of a class of the program stay what they are, also with a name that the library uses for itself.
type Loose = Record<string, unknown>;
class Task { __state = 1; __value = "v"; __settled(): string { return `settled ${this.__state}`; } }
class Later extends EventTarget {
  __state = "mine";
  __hasAbortListener(): boolean { return false; }
  __handled(): string { return "handled by " + this.__state; }
}
class Clock extends Date { __clone(): string { return "clone " + this.getTime(); } }
class Failure extends Error { __value = 7; }

const task = new Task(), later = new Later(), clock = new Clock(3), failure = new Failure("f");
console.log(JSON.stringify(task), "__state" in task, "__settled" in task, (task as unknown as Loose)["__value"], task.__settled());
console.log(JSON.stringify({ ...task }));
console.log("__state" in later, "__value" in later, Object.keys(later).join(" "), later.__handled(), later.__hasAbortListener());
later.__state = "changed";
console.log((later as unknown as Loose).__state, later.dispatchEvent(new Event("x")));
console.log("__clone" in clock, clock.__clone(), clock.toISOString());
console.log(Object.keys(failure).join(" "), failure.__value, failure.message, structuredClone({ __state: 1 }).__state);
const key = ["__state", "__value"][Number(task.__state) - 1]!;
(task as unknown as Loose)[key] = 9;
console.log(task.__state, task.__settled(), Reflect.has(task, "__value"), Reflect.get(task, "__value") as unknown);
