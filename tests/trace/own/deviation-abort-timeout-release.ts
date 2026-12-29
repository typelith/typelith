// @isolate: The fresh heap and job boundary determine when the target is collected.
// @deviation: R7 — WeakRef: when a target is collected is not specified. Here a signal that nothing waits for is released at the end of the job, long before the deadline of its AbortSignal.timeout; V8 collects later or not at all in a short program.
const state = (w: WeakRef<AbortSignal>): string => (w.deref() === undefined ? "gone" : "live");
const pause = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const unused = (): WeakRef<AbortSignal> => new WeakRef(AbortSignal.timeout(60000));
const removed = (): WeakRef<AbortSignal> => {
  const s = AbortSignal.timeout(60000);
  const f = (): void => {};
  s.addEventListener("abort", f);
  s.onabort = f;
  s.removeEventListener("abort", f);
  s.onabort = null;
  return new WeakRef(s);
};
const listened = (): WeakRef<AbortSignal> => {
  const s = AbortSignal.timeout(60000);
  s.addEventListener("abort", () => {});
  return new WeakRef(s);
};
const source = (): WeakRef<AbortSignal> => {
  const s = AbortSignal.timeout(60000);
  AbortSignal.any([s]).addEventListener("abort", () => {});
  return new WeakRef(s);
};
const root = new AbortController();
const detached = (): WeakRef<AbortSignal> => {
  const cleanup = new AbortController();
  const dependent = AbortSignal.any([root.signal]);
  dependent.addEventListener("abort", () => {}, { signal: cleanup.signal });
  cleanup.abort();
  return new WeakRef(dependent);
};
const automatic = detached();
const refs = [unused(), removed(), listened(), source()];
await pause();
await pause();
if (state(automatic) !== "gone") throw new Error("removed listener kept the dependent alive");
root.abort();
console.log(refs.map(state).join());
