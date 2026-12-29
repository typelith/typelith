// AbortSignal.timeout keeps the signals that somebody still waits for until its deadline, whatever is collected before it.
import { serve } from "lith:http";

class Link { next: Link | null = null; constructor(readonly id: number) {} }
// enough garbage, most of it cycles, for a collection in either engine
function churn(): number {
  let sum = 0;
  for (let i = 0; i < 100000; i++) {
    const a = new Link(i);
    const b = new Link(1);
    a.next = b;
    b.next = a;
    sum += b.id;
  }
  return sum;
}
const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const name = (e: unknown): string => (e as DOMException).name;
const log: string[] = [];

// 1. only the listener is left; 2. only a signal made from it, listened to or only looked at later
const DEADLINE = 1000;
function start(): AbortSignal {
  AbortSignal.timeout(DEADLINE).addEventListener("abort", (e) => log.push("listener " + name((e.target as AbortSignal).reason)));
  AbortSignal.any([AbortSignal.timeout(DEADLINE)]).addEventListener("abort", (e) => log.push("any " + name((e.target as AbortSignal).reason)));
  const other = new AbortController();
  AbortSignal.any([AbortSignal.any([other.signal, AbortSignal.timeout(DEADLINE)])]).onabort = () => log.push("any of any");
  // a listener that comes and goes does not end the wait of the one that stays
  const s = AbortSignal.timeout(DEADLINE);
  const gone = (): void => { log.push("never"); };
  const both = AbortSignal.any([s]);
  both.addEventListener("abort", gone);
  AbortSignal.any([s]).addEventListener("abort", () => log.push("second"));
  both.removeEventListener("abort", gone);
  return AbortSignal.any([AbortSignal.timeout(DEADLINE)]);
}
const looked = start();

// 3. only the promise of a fetch is left; the server never answers
const server = await serve({ port: 0 }, () => new Promise<Response>(() => {}));
const request = (): Promise<string> =>
  fetch(`http://127.0.0.1:${server.port}/`, { signal: AbortSignal.timeout(DEADLINE) }).then(() => "answered", (e: unknown) => "fetch " + name(e));
const pending = request();

await pause(0);
console.log(churn(), looked.aborted);
await pause(0);
console.log(churn(), log.length);
console.log(await pending);
await pause(50);
console.log(log.sort().join("\n"));
console.log(looked.aborted, name(looked.reason));
await server.close({ force: true });
