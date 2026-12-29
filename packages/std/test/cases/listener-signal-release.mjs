// A long-lived signal holds a listener, and through it the target, only while the listener is registered.
import assert from "node:assert/strict";
import { it } from "node:test";

export const cases = { "listener-signal-release": `
const app = new AbortController();
const signal = app.signal;
function target(how: string): WeakRef<EventTarget> {
  const t = new EventTarget();
  const f = (): void => { if (t.dispatchEvent === undefined) console.log("never"); };
  t.addEventListener("x", f, { signal, once: how === "once" });
  if (how === "removed") t.removeEventListener("x", f);
  if (how === "once") t.dispatchEvent(new Event("x"));
  return new WeakRef(t);
}
export async function run() {
  const refs = ["removed", "once", "kept"].map((how) => [how, target(how)] as const);
  let calls = 0;
  const own = new EventTarget();
  own.addEventListener("x", () => { calls++; }, { signal });
  own.addEventListener("x", () => { calls += 10; }, { signal, once: true });
  own.dispatchEvent(new Event("x"));
  own.dispatchEvent(new Event("x"));
  await new Promise<void>((r) => setTimeout(r, 0));
  for (const [how, ref] of refs) console.log(how, ref.deref() === undefined ? "released" : "held");
  app.abort();
  own.dispatchEvent(new Event("x"));
  await new Promise<void>((r) => setTimeout(r, 0));
  console.log(calls, refs[2]![1].deref() === undefined ? "released" : "held");
}
` };
export function tests(c) {
  it("a signal lets go: removed and once listeners", () => {
    assert.equal(c.run("listener-signal-release"), "removed released\nonce released\nkept held\n12 released\n");
  });
}
