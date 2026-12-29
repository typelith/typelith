// While something else is pending, AbortSignal.timeout fires on time, also when only its listener (or a listener of a signal
// made from it) still refers to it. A signal that nothing refers to is not needed any more.
export {};
const start = performance.now();
const reason = (s: AbortSignal): string => (s.reason as DOMException).name;
const held = AbortSignal.timeout(20);
const parent = AbortSignal.any([held, AbortSignal.timeout(30000)]);
AbortSignal.timeout(40).addEventListener("abort", (e) => console.log("listener", reason(e.target as AbortSignal)));
AbortSignal.any([AbortSignal.timeout(60)]).addEventListener("abort", (e) => console.log("any", reason(e.target as AbortSignal)));
AbortSignal.any([AbortSignal.any([AbortSignal.timeout(80), new AbortController().signal])]).onabort = () => console.log("any of any");
const removed = (): void => console.log("never: removed");
{
  const s = AbortSignal.timeout(50);
  const a = AbortSignal.any([s]);
  a.addEventListener("abort", removed);
  a.removeEventListener("abort", removed);
}
for (let i = 0; i < 2000; i++) { AbortSignal.timeout(i % 100); AbortSignal.any([AbortSignal.timeout(10)]); }
const early = new AbortController();
const both = AbortSignal.any([early.signal, AbortSignal.timeout(100)]);
both.addEventListener("abort", () => console.log("both", both.reason));
early.abort("early");
const wait = (s: AbortSignal): Promise<string> => new Promise((r) => s.addEventListener("abort", () => r(reason(s))));
const other = setTimeout(() => console.log("never: too late"), 20000);
void (async () => {
  console.log("awaited", await wait(AbortSignal.timeout(120)));
  console.log(held.aborted, reason(held), parent.aborted, reason(parent), performance.now() - start < 15000);
  clearTimeout(other);
})();
AbortSignal.timeout(30000).addEventListener("abort", () => console.log("never: far"));
