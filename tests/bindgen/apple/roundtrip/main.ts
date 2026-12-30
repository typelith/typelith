import { swiftTransport } from "@typelith/bindgen-darwin";
import { installTransport, PlatformError, Thing, live, twice, refuse, later, each, reverse, onMain, slow, startsWith, matches, ticks } from "./src/gen/macos.gen.ts";

installTransport(swiftTransport("Probe"));

function failure(e: unknown): string {
  return e instanceof PlatformError ? `${e.code} ${e.message}` : String(e);
}
async function main(): Promise<void> {
  const a = Thing.init(20);
  console.log("sync", a.n(), twice(a), live());
  const b = await later(a.n());
  console.log("async", b.n(), live());
  try { refuse(); } catch (e) { console.log("throws", failure(e)); }
  const seen: number[] = [];
  await each(3, (i) => { seen.push(i); });
  await new Promise<void>((done) => { setTimeout(done, 50); });
  console.log("callback", seen.join(","));
  console.log("data", Array.from(reverse(new Uint8Array([1, 2, 3]))).join(","));
  try { console.log("main", await onMain()); } catch (e) { console.log("main", failure(e)); }
  // a release right after a call must not overtake it (each runs in a Task of its own)
  let answered = 0;
  for (let i = 0; i < 500; i++) {
    const c = Thing.init(1);
    const pending = slow(c);
    const closing = c.close();
    try { answered += await pending; } catch { /* the release ran first */ }
    await closing;
  }
  console.log("closed after the call", answered);
  const p = startsWith("li");
  console.log("predicate", matches(p, "lith"), matches(p, "swift"));
  await p.close();
  const t = ticks();
  console.log("tick", Number(await t.next()));
  const waiting = t.next().then(() => "answered", failure);
  await t.close();
  console.log("cancelled", await waiting);
  await a.close();
  await b.close();
  // close() does not wait for the release to run
  await new Promise<void>((done) => { setTimeout(done, 50); });
  console.log("released", live());
  try { a.n(); } catch (e) { console.log("closed", failure(e)); }
}
await main();
