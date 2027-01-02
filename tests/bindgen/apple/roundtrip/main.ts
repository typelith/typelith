import { objc } from "lith:ffi";
import { Thing, Trouble_from, live, twice, refuse, overload, later, lateRefusal, each, reverse, onMain, slow, startsWith, matches, ticks, next, area, unit, table, half, sizes, tighten, words,
  onlyLater, type Shape } from "./src/gen/macos.gen.ts";

function failure(e: unknown): string {
  return e instanceof objc.ObjcError ? `${e.domain} ${e.code} ${e.message}` : String(e);
}
async function main(): Promise<void> {
  const a = Thing.init(20);
  console.log("sync", a.n, twice(a), live());
  const b = await later(a.n);
  console.log("async", b.n, live());
  try { refuse(); } catch (e) { console.log("throws", failure(e)); }
  const seen: number[] = [];
  await each(3, i => { seen.push(i); });
  await new Promise<void>(done => { setTimeout(done, 50); });
  console.log("callback", seen.join(","));
  console.log("data", Array.from(reverse(new Uint8Array([1, 2, 3]))).join(","));
  console.log("main", await onMain());
  // the call holds what it was given: a release right after it takes nothing away
  let answered = 0;
  for (let i = 0; i < 500; i++) {
    const c = Thing.init(1), pending = slow(c);
    c.close();
    answered += await pending;
  }
  console.log("closed after the call", answered);
  using p = startsWith("li");
  console.log("predicate", matches(p, "lith"), matches(p, "swift"));
  const t = ticks();
  console.log("tick", Number(await t.next()));
  const waiting = t.next().then(() => "answered", failure);
  await new Promise<void>(done => { setTimeout(done, 20); });
  console.log("twice", await t.next().then(() => "answered", failure));
  t.close();
  t.close();
  console.log("cancelled", await waiting);
  const some: number[] = [];
  for await (const n of words(3)) some.push(Number(n));
  const more = words(9);
  for await (const n of more) if (n === 1n) break;
  console.log("left", await more.next().then(() => "answered", () => "closed"));
  console.log("sequence", some.join(","));

  // values: an enum with and without something in its cases, a struct, what can be missing, and collections of them
  console.log("enum", next({ kind: "low" }).kind, next({ kind: "high" }).kind);
  const shapes: Shape[] = [{ kind: "circle", radius: 2 }, { kind: "box", _0: { least: 1n, most: 3n } }, { kind: "named", _0: "x", at: { kind: "high" } }, { kind: "nothing" }];
  console.log("values", shapes.map(s => area(s)).join(" "), JSON.stringify(unit("box"), (_, v: unknown) => typeof v === "bigint" ? Number(v) : v), unit("none"));
  console.log("struct", tighten({ least: -5n, most: 9007199254740993n }).most);
  console.log("missing", half(4), half(5), half(null));
  console.log("map", [...table(new Map([["a", 1.5], ["b", null]]))].map(([k, v]) => `${k}=${v === null ? "null" : v.join("+")}`).sort().join(" "));
  console.log("list", sizes([1n, null, 3n]).join(","));

  // an error says what its case carries, and is that value again
  for (const which of [0, 1, 2]) {
    const e: unknown = await lateRefusal(which).catch((e: unknown) => e);
    console.log("error", failure(e), "|", e instanceof Error && e.cause !== undefined ? failure(e.cause) : "no cause", "|", JSON.stringify(Trouble_from(e), (_, v: unknown) => v instanceof objc.ObjcError ? failure(v) : v));
  }
  console.log("another error", Trouble_from(new objc.ObjcError("x", 1)), Trouble_from(new Error("y")));
  try { overload(""); } catch (e) { console.log("argument", failure(e)); }
  try { onlyLater(); } catch (e) { console.log("later", failure(e)); }

  a.close();
  b.close();
  await new Promise<void>(done => { setTimeout(done, 50); });
  console.log("released", live());
  try { console.log(a.n); } catch (e) { console.log("closed", e instanceof TypeError || e instanceof Error); }
}
await main();
