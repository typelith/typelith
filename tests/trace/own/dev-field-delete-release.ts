// @isolate: The fresh heap and job boundary determine when a released target is collected.
// @deviation: R7 — WeakRef: when a target is collected is not specified. lith releases an object when its last reference goes away (deleting a field that holds the only reference releases it exactly once); V8 collects much later or never in a short program, so this test compares against .expected.
class Box {
  constructor(public name: string) {}
}

class Holder {
  a?: Box | undefined;
  b?: Box;
  keep: Box | null;
  constructor(a: Box, b: Box, keep: Box) {
    this.a = a;
    this.b = b;
    this.keep = keep;
  }
}

function tick(): Promise<void> {
  return new Promise<void>((r) => setTimeout(r, 0));
}

function state(w: WeakRef<Box>): string {
  const b = w.deref();
  return b === undefined ? "gone" : b.name;
}

const refs: WeakRef<Box>[] = [];
function holder(tag: string): Holder {
  const a = new Box(tag + "a"), b = new Box(tag + "b"), keep = new Box(tag + "k");
  refs.push(new WeakRef(a), new WeakRef(b), new WeakRef(keep));
  return new Holder(a, b, keep);
}

function tracked(name: string): Box {
  const b = new Box(name);
  refs.push(new WeakRef(b));
  return b;
}

async function main(): Promise<void> {
  const h = holder("1");
  await tick();
  console.log("held:", refs.map(state).join(" "));

  // deleting the only reference releases the box; deleting again (and through Reflect) releases nothing more
  delete h.a;
  console.log("delete twice:", delete h.a, Reflect.deleteProperty(h, "a"), Object.hasOwn(h, "a"));
  Reflect.deleteProperty(h, "b");
  await tick();
  console.log("deleted:", refs.map(state).join(" "), h.a === undefined, h.b === undefined, h.keep?.name);

  // a re-added field owns its new box (it takes its declared slot again); deleting it again releases that one
  h.a = tracked("again");
  await tick();
  console.log("re-added:", state(refs[3]!), h.a?.name, Object.keys(h).join(","));
  delete h.a;
  await tick();
  console.log("re-deleted:", state(refs[3]!), Object.keys(h).join(","));

  // the non-configurable `Box | null` field is not deleted: its box stays
  let threw = "no";
  try {
    delete (h as unknown as Record<string, unknown>).keep;
  } catch (e) {
    threw = e instanceof TypeError ? "TypeError" : "other";
  }
  await tick();
  console.log("keep:", threw, state(refs[2]!), h.keep?.name);

  // many holders: each deleted field's box goes away, none twice
  const many: Holder[] = [];
  for (let i = 0; i < 50; i++) many.push(holder("m" + i));
  for (const m of many) { delete m.a; delete m.b; delete m.a; }
  await tick();
  let gone = 0, kept = 0;
  for (let i = 4; i < refs.length; i++) {
    if (refs[i]!.deref() === undefined) gone++;
    else kept++;
  }
  console.log("many:", gone, kept, many.every((m) => m.keep !== null));
}

main();
