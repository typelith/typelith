// @deviation: R6 — AsyncContext is a global here; Node 26 has none, so this test compares against .expected.
const out: string[] = [];
const v = new AsyncContext.Variable<string>({ name: "req", defaultValue: "dflt" });
const n = new AsyncContext.Variable<number>();
const note = (w: string): void => { out.push(w + "=" + String(v.get()) + "/" + String(n.get())); };
function flush(title: string): void {
  console.log(title + ": " + out.join(" "));
  out.length = 0;
}
function tick(): Promise<void> {
  return new Promise<void>((r) => setTimeout(r, 0));
}

// name, defaultValue, nesting, return value, a throw restores
out.push("name=" + v.name + " anon=" + JSON.stringify(n.name));
note("top");
const r = v.run("a", () => {
  note("a");
  n.run(1, () => {
    note("a1");
    v.run("b", () => note("b1"));
    note("a1 again");
  });
  try {
    v.run("c", () => { throw new Error("x"); });
  } catch (e) {
    note("after throw");
  }
  return v.get() + "!";
});
note("top again");
out.push("r=" + r);
// run(undefined) shadows the default
const u = new AsyncContext.Variable<string | undefined>({ defaultValue: "d" });
out.push("u " + String(u.get()) + " " + u.run(undefined, () => String(u.get())));
flush("variable");

// Snapshot: captures at construction; run switches to it; wrap binds a function
let snap: AsyncContext.Snapshot = new AsyncContext.Snapshot();
const wrapped = v.run("w", () => n.run(9, () => AsyncContext.Snapshot.wrap((x: number, y: string) => String(v.get()) + x + y + String(n.get()))));
v.run("s", () => { snap = new AsyncContext.Snapshot(); });
v.run("other", () => {
  snap.run(() => note("in snapshot"));
  note("after snapshot");
  out.push("wrapped=" + wrapped(1, "z"));
});
const empty = new AsyncContext.Snapshot();
v.run("q", () => empty.run(() => note("empty snapshot")));
flush("snapshot");

// propagation: then (registration), await, queueMicrotask, timers
let res: () => void = () => {};
const p = v.run("create", () => new Promise<void>((r2) => { res = r2; }));
v.run("register", () => { p.then(() => note("then")); });
v.run("resolve", () => res());
v.run("micro", () => queueMicrotask(() => note("microtask")));
v.run("timer", () => setTimeout(() => note("timeout"), 0));
async function task(tag: string): Promise<void> {
  await null;
  note(tag + " after await");
  await tick();
  note(tag + " after tick");
}
await Promise.all([v.run("t1", () => task("t1")), n.run(2, () => task("t2"))]);
await tick();
flush("propagation");

// AsyncLocalStorage is a Variable underneath; a user subclass of Variable; a class value
const als = new AsyncLocalStorage<string>({ defaultValue: "als-default" });
out.push("als " + String(als.getStore()) + " " + als.run("in", () => String(als.getStore())));
class Tagged extends AsyncContext.Variable<string> {
  tagged(): string { return "<" + String(this.get()) + ">"; }
}
const t = new Tagged();
out.push(t.run("x", () => t.tagged()) + t.tagged());
const V = Tagged;
const fromValue = new V({ defaultValue: "five" });
out.push("value class " + fromValue.tagged() + " " + fromValue.run("six", () => fromValue.tagged()));
flush("classes");
