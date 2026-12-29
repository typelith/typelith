// Fixture: a program over `lith bindgen ir demo.json --roots Store,version,now -o gen` and the hand-written native
// side of loopback.ts: every wire shape of the projection (struct / enum / recursive struct / optional / array / map /
// attachment / callback / handle), main-thread promotion, PlatformError, the depth guard, execBatch slots and the Lease.
import { DemoBatch, installTransport, now, PlatformError, Store, version, type Change, type Tree } from "./gen/loopback.gen.js";
import { Loopback } from "./loopback.js";

const loop = new Loopback();
installTransport(loop);
const describe = (c: Change): string => c.kind === "Added" ? `added ${c.id} ${c.item.name}` : c.kind === "Removed" ? `removed ${c.id}` : "cleared";
const message = (e: unknown): string => e instanceof PlatformError ? `${e.code} ${e.message}` : e instanceof Error ? e.message : String(e);

console.log("version", version());
console.log("now", await now(), "main hops", loop.mainHops);
const store = Store.open("/data");
const seen: string[] = [];
console.log("watch", store.watch(async (c) => { seen.push(describe(c)); return c.kind === "Added"; }));
const a = store.add({ name: "apple", qty: 3, tags: ["fruit", "red"], note: undefined });
const b = store.add({ name: "kiwi", qty: 12, tags: ["fruit"], note: "fuzzy" });
console.log("ids", a, b);
const got = store.get(b);
console.log("get", got?.name, got?.qty, got?.tags.join("+"), got?.note);
console.log("missing", store.get(99n));
console.log("remove", store.remove(a), store.remove(a));
await loop.settle();
console.log("seen", seen.join(", "));
console.log("notes", loop.notes.join(", "));
const byTag = await store.byTag();
for (const [tag, items] of byTag) console.log("tag", tag, items.map((i) => i === undefined ? "-" : i.name).join(","));
console.log("reverse", Array.from(store.reverse(new Uint8Array([1, 2, 3, 250]))).join(","));
const tree: Tree = {
  label: "root", next: { label: "n", children: [], next: undefined },
  children: [{ label: "a", children: [{ label: "b", children: [], next: undefined }], next: undefined }],
};
console.log("depth", store.depth(tree));
let deep: Tree = { label: "x", children: [], next: undefined };
for (let i = 0; i < 70; i++) deep = { label: "x", children: [], next: deep };
try {
  store.depth(deep);
} catch (e) {
  console.log("too deep", message(e));
}
await store.lock("ok");
console.log("locked");
try {
  await store.lock("deny");
} catch (e) {
  console.log("lock", message(e));
}

const before = loop.transitions;
const batch = new DemoBatch();
const kid = batch.Store_child(store, "kid");
const plum = batch.Store_add(kid, { name: "plum", qty: 1, tags: ["fruit"], note: undefined });
const merged = batch.Store_merge(store, kid);
const v = batch.version();
const hop = batch.Store_byTag(store);
await batch.run();
console.log("batch", plum.get(), merged.get(), v.get(), "transitions", loop.transitions - before, "main hops", loop.mainHops);
console.log("batch byTag", [...hop.get().keys()].join(","));
try {
  batch.version();
} catch (e) {
  console.log("again", message(e));
}
const failing = new DemoBatch();
const first = failing.Store_add(store, { name: "fig", qty: 2, tags: [], note: undefined });
failing.Store_lock(store, "deny");
try {
  await failing.run();
} catch (e) {
  console.log("batch", message(e));
}
try {
  first.get();
} catch (e) {
  console.log("slot", message(e));
}

{
  await using scoped = Store.open("/scoped");
  console.log("scoped", scoped.handle);
}
console.log("released", loop.released.join(","));
await kid.get().close();
await store.close();
await store.close();
try {
  store.get(1n);
} catch (e) {
  console.log("closed", message(e));
}
console.log("released", loop.released.join(","));
