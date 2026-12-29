// @isolate: Check callback delivery with a fresh heap and task queue.
// @deviation: R7 — FinalizationRegistry: when a target is collected, and so when its cleanup callback runs, is not specified. Here the callback runs as a task of its own after the job in which the target's last reference went away; V8 collects much later or never in a short program, so this test compares against .expected.
//
// Strong references are entries of the global map `held`; targets are made in helper functions (see
// dev-weakref-release.ts). Callbacks for targets released in the same job are logged sorted: their order is the order
// of release, which is the collector's business; for one target they run in the order of registration.
class Box {
  constructor(public name: string) {}
}

const held = new Map<string, unknown>();
const log: string[] = [];

function tick(): Promise<void> {
  return new Promise<void>((r) => setTimeout(r, 0));
}

function flush(title: string, sorted: boolean): void {
  const lines = sorted ? log.slice().sort() : log;
  console.log(title + ": " + (lines.length === 0 ? "(none)" : lines.join(", ")));
  log.length = 0;
}

function make(key: string): Box {
  const b = new Box(key);
  held.set(key, b);
  return b;
}

const reg = new FinalizationRegistry<string>((h) => {
  log.push(h);
});
const reg2 = new FinalizationRegistry<string>((h) => {
  log.push("reg2:" + h);
});

async function main(): Promise<void> {
  // 1. a target that nothing holds: the callback runs after this job, never inside register or the release
  ((): void => {
    reg.register(new Box("temp"), "temp");
  })();
  flush("1 same job", false);
  await Promise.resolve();
  flush("1 after a microtask", false);
  await tick();
  flush("1 after a task", false);

  // 2. a held target: nothing until its holder lets go; held values of any kind
  const anyReg = new FinalizationRegistry<unknown>((h) => {
    log.push(typeof h + " " + (h === undefined ? "-" : JSON.stringify(h)));
  });
  ((): void => {
    reg.register(make("a"), "a");
    anyReg.register(make("n"), 42);
    anyReg.register(make("o"), { id: 7, tags: ["x"] });
    anyReg.register(make("u"), undefined);
  })();
  await tick();
  await tick();
  flush("2 held", false);
  held.delete("a");
  flush("2 dropped, same job", false);
  await tick();
  flush("2 a", false);
  held.delete("n");
  await tick();
  flush("2 n", false);
  held.delete("o");
  await tick();
  flush("2 o", false);
  held.delete("u");
  await tick();
  flush("2 u", false);

  // 3. one target registered several times, in two registries: every registration gets its callback, in order
  ((): void => {
    const t = make("multi");
    reg.register(t, "multi-1");
    reg2.register(t, "multi-2");
    reg.register(t, "multi-3");
    reg.register(t, "multi-3");
    reg2.register(t, "multi-4");
  })();
  await tick();
  held.delete("multi");
  await tick();
  flush("3", false);

  // 4. targets released in separate jobs: callbacks in that order; in one job: all of them
  ((): void => {
    for (const k of ["s1", "s2", "s3", "g1", "g2", "g3"]) reg.register(make(k), k);
  })();
  await tick();
  held.delete("s2");
  await tick();
  held.delete("s3");
  await tick();
  held.delete("s1");
  await tick();
  flush("4 separate", false);
  held.delete("g1");
  held.delete("g2");
  held.delete("g3");
  await tick();
  flush("4 together", true);

  // 5. unregister: by token, a token shared by several targets, the target as its own token, twice, unknown token
  const tokA = make("tokA");
  const tokShared = make("tokShared");
  ((): void => {
    reg.register(make("u1"), "u1", tokA);
    reg.register(make("u2"), "u2", tokShared);
    reg.register(make("u3"), "u3", tokShared);
    reg.register(make("u4"), "u4");
    const u5 = make("u5");
    reg.register(u5, "u5", u5);
    reg.register(u5, "u5-plain");
    const u6 = make("u6");
    reg.register(u6, "u6", u6);
    reg2.register(make("u7"), "u7", tokA);
  })();
  console.log("5 unregister:", reg.unregister(tokA), reg.unregister(tokA), reg.unregister(tokShared), reg.unregister(held.get("u5") as Box), reg.unregister(new Box("unknown")));
  for (const k of ["u1", "u2", "u3", "u4", "u5", "u6", "u7"]) held.delete(k);
  await tick();
  flush("5", true);

  // 6. register again after unregister; a token that dies before its target; unregister of a later registration only
  ((): void => {
    const t = make("again");
    reg.register(t, "again-1", tokA);
    console.log("6 unregister:", reg.unregister(tokA));
    reg.register(t, "again-2", tokA);
    reg.register(make("orphan"), "orphan", new Box("short-lived token"));
    const k = make("keep-first");
    reg.register(k, "keep-first-1");
    reg.register(k, "keep-first-2", tokShared);
    reg.unregister(tokShared);
  })();
  await tick();
  held.delete("again");
  held.delete("orphan");
  held.delete("keep-first");
  await tick();
  flush("6", true);
  console.log("6 after:", reg.unregister(tokA), reg.unregister(tokShared));

  // 7. the token is held weakly: a registration does not keep it alive; unregistering in the job that released the target
  const wTok = ((): WeakRef<Box> => {
    const tok = new Box("weak token");
    reg.register(make("t7"), "t7", tok);
    reg.register(make("t7b"), "t7b", tokA);
    return new WeakRef(tok);
  })();
  await tick();
  console.log("7 token:", wTok.deref());
  held.delete("t7b");
  console.log("7 unregister:", reg.unregister(tokA));
  held.delete("t7");
  await tick();
  flush("7", false);

  // 8. each callback is a job of its own: its microtasks run before the next callback; a callback may register,
  //    unregister and release
  const chatty = new FinalizationRegistry<string>((h) => {
    log.push("cb " + h);
    Promise.resolve().then(() => {
      log.push("microtask of " + h);
    });
    if (h === "first") chatty.register(new Box("made in a callback"), "from-callback");
    if (h === "from-callback") held.delete("released in a callback");
  });
  ((): void => {
    const t = make("c8");
    chatty.register(t, "first");
    chatty.register(t, "second");
    chatty.register(make("released in a callback"), "third");
  })();
  await tick();
  held.delete("c8");
  await tick();
  await tick();
  await tick();
  flush("8", false);

  // 9. a registry that goes away takes its registrations with it: no callbacks, the held values are released
  const wHeld = ((): WeakRef<Box> => {
    const gone = new FinalizationRegistry<Box>((h) => {
      log.push("never " + h.name);
    });
    const h = new Box("held by a dead registry");
    gone.register(make("r9"), h);
    gone.register(make("r9b"), h, tokA);
    return new WeakRef(h);
  })();
  await tick();
  console.log("9 held value:", wHeld.deref());
  held.delete("r9");
  held.delete("r9b");
  await tick();
  flush("9", false);

  // 10. a held value that refers to another registered target keeps it alive until its own callback has run
  ((): void => {
    const inner = new Box("inner");
    reg.register(inner, "inner");
    anyReg.register(make("outer"), inner);
  })();
  await tick();
  flush("10 before", false);
  held.delete("outer");
  await tick();
  await tick();
  flush("10 after", false);
  anyReg.unregister(held); // a registry that nobody reads again is gone, and its registrations with it

  // 11. many registrations, half unregistered, released over several jobs
  let count = 0;
  let sum = 0;
  const counter = new FinalizationRegistry<number>((h) => {
    count++;
    sum += h;
  });
  // (a registry is an object like any other: held here, or it would go away after its last use below)
  held.set("counter", counter);
  const tokens: Box[] = [];
  held.set("tokens", tokens);
  ((): void => {
    for (let i = 0; i < 2000; i++) {
      const t = make("m" + i);
      const tok = new Box("tok" + i);
      tokens.push(tok);
      counter.register(t, i, tok);
      if (i % 4 === 0) counter.register(t, 10000, t);
    }
  })();
  let removed = 0;
  for (let i = 0; i < 2000; i += 2) if (counter.unregister(tokens[i]!)) removed++;
  for (let i = 0; i < 2000; i += 8) if (counter.unregister(held.get("m" + i) as Box)) removed++;
  for (let i = 0; i < 2000; i++) {
    held.delete("m" + i);
    if (i % 500 === 499) await tick();
  }
  await tick();
  console.log("11:", removed, count, sum);

  // 12. at the end: targets released by the last job get their callbacks before the program exits; live ones do not
  reg.register(make("alive at exit"), "never (alive at exit)");
  ((): void => {
    exitReg.register(new Box("last"), "released in the last job");
  })();
  flush("12", false);
  console.log("held:", held.size);
}

const exitReg = new FinalizationRegistry<string>((h) => {
  console.log("exit callback:", h);
  Promise.resolve().then(() => console.log("exit callback's microtask"));
});
main();
