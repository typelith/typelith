// getters / setters in object literals: lowered by static shape, accessors are enumerable own properties of the object;
// reads and writes through an interface (declaring only plain properties) call the accessors, and reflection (Object.keys / JSON / spread / Object.assign / console.log) follows JS.

class Signal<T> {
  private subs: (() => void)[] = [];
  constructor(private v: T) {}
  get value(): T { return this.v; }
  set value(n: T) { this.v = n; for (const s of this.subs) s(); }
  subscribe(f: () => void): void { this.subs.push(f); }
}
function signal<T>(v: T): Signal<T> { return new Signal<T>(v); }
function effect(f: () => void, deps: Signal<unknown>[]): void { f(); for (const d of deps) d.subscribe(f); }

// 1. a hook returns a live object, the caller sees only the interface
interface Action { readonly pending: boolean; clear(): void; run(): void }
function useAction(): Action {
  const pending = signal(false);
  return {
    get pending() { return pending.value; },
    clear() { pending.value = false; },
    run() { pending.value = true; },
  };
}
const act = useAction();
console.log(act.pending);
act.run();
console.log(act.pending);
const seen: boolean[] = [];
effect(() => { seen.push(act.pending); }, []);
act.clear();
console.log(act.pending, seen.join(","));

// a getter referring to its own object; async methods
const values = signal<Record<string, string>>({});
const busy = signal(false);
const form = {
  get values(): Record<string, string> { return values.value; },
  get dirty(): boolean { return Object.keys(values.value).length > 0; },
  get guard(): { dirty: boolean; pending: boolean } { return { dirty: form.dirty, pending: busy.value }; },
  setValue(n: string, v: string): void { values.value = { ...values.value, [n]: v }; },
  async submit(): Promise<string> { busy.value = true; await null; busy.value = false; return JSON.stringify(form.values); },
};
console.log(JSON.stringify(form.guard));
form.setValue("name", "lith");
console.log(JSON.stringify(form.guard), form.values["name"]);
form.submit().then((s) => console.log("submitted", s, JSON.stringify(form.guard)));
console.log("during", JSON.stringify(form.guard));

// an exported singleton, getters with return type annotations
const active = signal("en");
export const i18n = {
  get locale(): string { return active.value; },
  _(d: string, v?: string): string { return active.value + ":" + d + (v ?? ""); },
};
console.log(i18n.locale, i18n._("hi"));
active.value = "zh";
console.log(i18n.locale, i18n._("hi", "!"));

// 2. getter + setter pairs, this, interfaces
interface Temp { celsius: number; readonly kelvin: number }
const t0 = {
  k: 273,
  get celsius(): number { return this.k - 273; },
  set celsius(c: number) { this.k = c + 273; },
  get kelvin(): number { return this.k; },
};
const t: Temp = t0;
t.celsius = 25;
console.log(t.celsius, t.kelvin);
t.celsius += 5;
console.log(t.celsius, t.kelvin);
function warm(x: Temp): void { x.celsius = x.celsius + 1; }
warm(t);
console.log(t.celsius, t.kelvin);

// setter only: reads undefined; getter only: writing throws TypeError (strict mode)
const log: string[] = [];
const sink = { set msg(m: string) { log.push(m); } } as { msg: string | undefined };
sink.msg = "a";
sink.msg = "b";
// read through a function: read directly here, TypeScript would narrow sink.msg to string by the assignment above
function readMsg(s: { msg: string | undefined }): string | undefined { return s.msg; }
console.log(readMsg(sink), log.join(""));
const ro = { get x(): number { return 1; } } as { x: number };
try { ro.x = 2; console.log("no throw"); } catch (e) { console.log(e instanceof TypeError); }

// 3. reflection: getters are enumerable own properties, in source order
let calls = 0;
const mixed = { a: 1, get b(): number { calls++; return this.a + 1; }, c: "c", get 'd-e'(): string { return "de"; } };
// a setter-only property is also an enumerable own property and reads undefined (TypeScript types it as number: read it only through reflection)
const wo = { g: 1, set f(v: number) { calls += v; } };
console.log(Object.keys(wo).join(","), JSON.stringify(wo), JSON.stringify(Object.values(wo)), "f" in wo);
wo.f = 100;
console.log(calls);
calls = 0;
console.log(Object.keys(mixed).join(","), calls);
console.log(JSON.stringify(mixed), calls);
console.log(JSON.stringify(Object.values(mixed)), calls);
console.log(JSON.stringify(Object.entries(mixed)), calls);
console.log("b" in mixed, "d-e" in mixed, "g" in mixed);
const copy = { ...mixed };
console.log(JSON.stringify(copy), calls);
mixed.a = 10;
console.log(copy.b, mixed.b, calls);
const assigned = Object.assign({ a: 0, b: 0 }, { get b(): number { return 42; } });
console.log(JSON.stringify(assigned));
console.log(mixed);
console.log({ get x(): number { return 1; }, set x(v: number) {}, y: 2 });

// live objects in closures and arrays
const counters = [1, 2, 3].map((i) => {
  let n = i;
  return { get n(): number { return n; }, inc(): void { n += 10; } };
});
for (const c of counters) c.inc();
console.log(counters.map((c) => c.n).join(","));
