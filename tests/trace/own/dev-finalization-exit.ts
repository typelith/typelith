// @isolate: Check callback delivery at exit with a fresh heap and task queue.
// @deviation: R7 — FinalizationRegistry: when a target is collected, and so when its cleanup callback runs, is not specified. Here a target released by the last job gets its callback before the program exits; V8 collects much later or never in a short program, so this test compares against .expected.
//
// The runtime skips the idle collection right before the program stops when nothing can observe it: no FinalizationRegistry registration and no WeakRef. This program keeps registrations alive to the end, so
// the last collection still runs: the callbacks below must still be delivered, after the last job's output.
class Box {
  name: string;
  other: Box | null = null;
  constructor(name: string) {
    this.name = name;
  }
}

const held = new Map<string, Box>();
const reg = new FinalizationRegistry<string>((h) => {
  console.log("exit callback:", h);
  Promise.resolve().then(() => console.log("microtask of", h));
});
// a registry whose registrations were all unregistered: no callback can come from it
const quiet = new FinalizationRegistry<string>((h) => {
  console.log("never:", h);
});

function tick(): Promise<void> {
  return new Promise<void>((r) => setTimeout(r, 0));
}

async function main(): Promise<void> {
  ((): void => {
    const tok = new Box("token");
    held.set("token", tok);
    for (let i = 0; i < 3; i++) quiet.register(new Box("q" + i), "q" + i, tok);
    console.log("unregistered:", quiet.unregister(tok));
  })();
  await tick();
  // plenty of acyclic and cyclic garbage before the end
  let made = 0;
  for (let i = 0; i < 20000; i++) {
    const a = new Box("a" + i);
    const b = new Box("b" + i);
    a.other = b;
    if (i % 2 === 0) b.other = a;
    made += a.name.length + b.name.length;
  }
  console.log("made:", made);
  ((): void => {
    const live = new Box("alive at exit");
    held.set("live", live);
    reg.register(live, "never (alive at exit)");
    reg.register(new Box("last"), "released in the last job");
    const w = new WeakRef(new Box("weak"));
    console.log("weak deref in its job:", w.deref()?.name);
  })();
  console.log("held:", held.size);
}

main();
