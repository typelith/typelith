// Ordering transcripts of the tee() close path. WHATWG Streams closes the two branches (and settles the cancel promise) inside the read request's
// close steps, i.e. at microtask level. Node defers that to process.nextTick (nodejs/node#39758), a non-standard queue that runs after the
// microtask queue has drained, so Node's transcripts put "closed" after t14. lith follows the specification and never uses a timer.
// These four scenarios are the ones of ordering.ts whose transcript contains a tee() branch settling through that close path; they are
// compared against lith's own (spec) ordering, not against Node (README.md, "Deviations from Node").
import { h, promise_test, trace } from "./harness.js";

function startTicks(log: string[], n: number): Promise<void> {
  let p: Promise<void> = Promise.resolve();
  for (let i = 1; i <= n; i++) {
    const label = "t" + String(i);
    p = p.then(() => { log.push(label); });
  }
  return p;
}

function mark<T>(log: string[], label: string, p: Promise<T>): Promise<void> {
  return p.then(() => { log.push(label); }, (e) => { log.push(label + " rejected " + (e instanceof Error ? e.name : String(e))); });
}

async function finish(log: string[], ticks: Promise<void>, name: string): Promise<void> {
  await ticks;
  await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
  log.push("macro");
  await new Promise<void>((resolve) => { setTimeout(resolve, 5); });
  trace(name, log);
}

function scenario(name: string, body: (log: string[]) => Promise<unknown>[]): void {
  promise_test(async () => {
    const log: string[] = [];
    const ticks = startTicks(log, 14);
    const pending = body(log);
    await Promise.race([Promise.all(pending.map((p) => h(p))), new Promise<void>((resolve) => { setTimeout(resolve, 20); })]);
    await finish(log, ticks, "order");
  }, "ordering: " + name);
}

scenario("tee(): both branches read", (log) => {
  const rs = new ReadableStream<number>({ start(c) { c.enqueue(1); c.close(); } });
  const [a, b] = rs.tee();
  const ra = a!.getReader();
  const rb = b!.getReader();
  return [mark(log, "a.read", ra.read()), mark(log, "b.read", rb.read()), mark(log, "a.closed", ra.closed), mark(log, "b.closed", rb.closed)];
});

scenario("tee(): cancel one branch then read the other to the end", (log) => {
  const rs = new ReadableStream<number>({ start(c) { c.enqueue(1); c.close(); }, cancel() { log.push("source cancel"); } });
  const [a, b] = rs.tee();
  const x = mark(log, "a.cancel", a!.cancel("a"));
  const rb = b!.getReader();
  return [x, mark(log, "b.read0", rb.read()), mark(log, "b.read1", rb.read()), mark(log, "b.closed", rb.closed)];
});

for (const state of ["closed", "cancelled"]) {
  promise_test(async () => {
    const log: string[] = [];
    const ticks = startTicks(log, 14);
    const rs = new ReadableStream<number>({
      start(c) { if (state === "closed") c.close(); },
      cancel() { log.push("source cancel"); },
    });
    if (state === "cancelled") await rs.cancel("x");
    const r = rs.getReader();
    r.releaseLock();
    const [a, b] = rs.tee();
    const pending: Promise<unknown>[] = [mark(log, "a.read", a!.getReader().read()), mark(log, "b.read", b!.getReader().read())];
    await Promise.race([Promise.all(pending.map((p) => h(p))), new Promise<void>((resolve) => { setTimeout(resolve, 3); })]);
    await finish(log, ticks, "readable " + state + " / tee");
  }, "ordering matrix: readable " + state + " then tee");
}
