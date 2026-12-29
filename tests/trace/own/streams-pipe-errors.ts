// Streams: pipe options, abort signals, errors and cancellation propagation.
const log: string[] = [];

function recWritable(name: string, hwm: number = 1): WritableStream<unknown> {
  return new WritableStream<unknown>({
    write(chunk) {
      log.push(name + ".write " + String(chunk));
    },
    close() {
      log.push(name + ".close");
    },
    abort(reason) {
      log.push(name + ".abort " + String(reason));
    },
  }, new CountQueuingStrategy({ highWaterMark: hwm }));
}

function recReadable(name: string, chunks: unknown[], end: "close" | "error" | "open"): ReadableStream<unknown> {
  return new ReadableStream<unknown>({
    start(c) {
      for (const x of chunks) c.enqueue(x);
      if (end === "close") c.close();
      if (end === "error") c.error("src-error");
    },
    cancel(reason) {
      log.push(name + ".cancel " + (reason instanceof Error ? reason.name : String(reason)));
    },
  });
}

async function settle(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "fulfilled";
  } catch (e) {
    return "rejected " + (e instanceof Error ? e.name : String(e));
  }
}

function flush(): Promise<void> {
  return new Promise<void>((r) => setTimeout(r, 0));
}

async function main(): Promise<void> {
  console.log("1", await settle(recReadable("r", [1, 2], "close").pipeTo(recWritable("w"))), log.join("|"));
  log.length = 0;
  console.log("2", await settle(recReadable("r", [1], "close").pipeTo(recWritable("w"), { preventClose: true })), log.join("|"));
  log.length = 0;
  console.log("3", await settle(recReadable("r", [1], "error").pipeTo(recWritable("w"))), log.join("|"));
  log.length = 0;
  console.log("4", await settle(recReadable("r", [1], "error").pipeTo(recWritable("w"), { preventAbort: true })), log.join("|"));
  log.length = 0;

  // destination errors: the source is canceled
  const bad = new WritableStream<unknown>({
    write(chunk) {
      throw new TypeError("dest broke on " + String(chunk));
    },
  });
  console.log("5", await settle(recReadable("r", [1, 2, 3], "open").pipeTo(bad)), log.join("|"));
  log.length = 0;
  const bad2 = new WritableStream<unknown>({ write(chunk) { throw new RangeError("x"); } });
  console.log("6", await settle(recReadable("r", [1], "open").pipeTo(bad2, { preventCancel: true })), log.join("|"));
  log.length = 0;

  // abort signal: before and during the pipe
  const ac = new AbortController();
  ac.abort("stop");
  console.log("7", await settle(recReadable("r", [1], "open").pipeTo(recWritable("w"), { signal: ac.signal })), log.join("|"));
  log.length = 0;
  const ac2 = new AbortController();
  const src = new ReadableStream<number>({
    start(c) { c.enqueue(1); },
    cancel(reason) { log.push("src.cancel " + (reason as DOMException).name); },
  });
  const p = src.pipeTo(recWritable("w"), { signal: ac2.signal });
  await flush();
  ac2.abort();
  console.log("8", await settle(p), log.join("|"));
  log.length = 0;

  // locked streams
  const locked = ReadableStream.from([1]);
  locked.getReader();
  console.log("9", await settle(locked.pipeTo(recWritable("w"))), locked.locked);
  try {
    locked.getReader();
  } catch (e) {
    console.log("9b", e instanceof TypeError);
  }

  // closed destination: the source is canceled
  const closedDest = recWritable("cw");
  await closedDest.close();
  console.log("10", await settle(recReadable("r", [1], "open").pipeTo(closedDest)), log.join("|"));
  log.length = 0;

  // tee: cancel both branches -> composite reason
  const teeSrc = new ReadableStream<number>({
    cancel(reason) { log.push("tee.cancel " + JSON.stringify(reason)); },
  });
  const [b1, b2] = teeSrc.tee();
  const c1 = b1.cancel("a");
  const c2 = b2.cancel("b");
  console.log("11", await settle(c1), await settle(c2), log.join("|"));
  log.length = 0;

  // tee: an error reaches both branches
  let errorIt: ((e: unknown) => void) | undefined;
  const [e1, e2] = new ReadableStream<number>({ start(c) { errorIt = (e: unknown) => c.error(e); } }).tee();
  const re1 = e1.getReader().read();
  const re2 = e2.getReader().read();
  errorIt!("boom");
  console.log("12", await settle(re1), await settle(re2));

  // writer: ready / desiredSize / backpressure
  let release: (() => void) | undefined;
  const slow = new WritableStream<number>({
    write(chunk) {
      log.push("slow.write " + chunk);
      return new Promise<void>((r) => { release = r; });
    },
  }, new CountQueuingStrategy({ highWaterMark: 2 }));
  const sw = slow.getWriter();
  console.log("13", sw.desiredSize);
  const w1 = sw.write(1);
  const w2 = sw.write(2);
  const w3 = sw.write(3);
  console.log("14", sw.desiredSize, log.join("|"));
  await flush();
  release!();
  await w1;
  console.log("15", sw.desiredSize, log.join("|"));
  release!();
  await w2;
  release!();
  await w3;
  await sw.ready;
  console.log("16", sw.desiredSize);
  log.length = 0;

  // abort while writing: pending writes reject, abort() waits for the in-flight write
  let finish: (() => void) | undefined;
  const ab = new WritableStream<number>({
    write(chunk) { return new Promise<void>((r) => { finish = r; }); },
    abort(reason) { log.push("ab.abort " + String(reason)); },
  }, new CountQueuingStrategy({ highWaterMark: 5 }));
  const aw = ab.getWriter();
  const x1 = settle(aw.write(1));
  const x2 = settle(aw.write(2));
  await flush();
  const abortP = settle(aw.abort("why"));
  await flush();
  console.log("17", log.join("|"));
  finish!();
  console.log("18", await x1, await x2, await abortP, log.join("|"), await settle(aw.closed));
  log.length = 0;

  // controller.signal is aborted by abort()
  let sig: AbortSignal | undefined;
  const sigStream = new WritableStream<number>({ start(c) { sig = c.signal; } });
  await sigStream.abort("r");
  console.log("19", sig!.aborted, sig!.reason);
}
main();
