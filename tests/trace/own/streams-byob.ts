async function rejection(p: Promise<unknown>): Promise<string> {
  try { await p; return "fulfilled"; } catch (e) { return (e as Error).name; }
}

async function main(): Promise<void> {
  let c: ReadableByteStreamController | undefined;
  const s = new ReadableStream<Uint8Array>({ type: "bytes", start(x) { c = x; } });
  const r = s.getReader({ mode: "byob" });
  const buf = new ArrayBuffer(16);
  const view = new Uint16Array(buf, 2, 4);
  console.log("invalid", await rejection(r.read(view, { min: 0 })), await rejection(r.read(view, { min: 5 })), buf.byteLength);
  const p = r.read(view, { min: 2 });
  const a = c!.byobRequest!;
  console.log("pending", s.locked, buf.byteLength, (a.view as Uint8Array).byteOffset, (a.view as Uint8Array).byteLength);
  console.log("detached", await rejection(r.read(view)));
  (a.view as Uint8Array)[0] = 1;
  a.respond(1);
  console.log("invalidated", a.view === null);
  const b = c!.byobRequest!;
  const bytes = (b.view as Uint8Array);
  bytes[0] = 2; bytes[1] = 3; bytes[2] = 4; bytes[3] = 5;
  b.respondWithNewView(bytes.subarray(0, 4));
  const v = (await p).value!;
  console.log("filled", b.view === null, v.byteOffset, v.length, v.buffer.byteLength, v[0], v[1]);
  const d = r.read(new DataView(new ArrayBuffer(7), 1, 4), { min: 2 });
  c!.enqueue(new Uint8Array([6]));
  const dv = (await d).value!;
  console.log("remainder", dv.byteOffset, dv.byteLength, dv.getUint8(0), dv.getUint8(1));
  const end = r.read(new Uint16Array(4), { min: 3 });
  const last = c!.byobRequest!;
  (last.view as Uint8Array)[0] = 7;
  last.respond(2);
  c!.close();
  c!.byobRequest!.respond(0);
  const partial = await end;
  const empty = await r.read(new Uint16Array(new ArrayBuffer(10), 4, 2));
  console.log("eof", partial.done, partial.value!.length, partial.value![0], empty.done, empty.value!.length, empty.value!.byteOffset);
  r.releaseLock();
  console.log("unlocked", s.locked);

  const odd = new ReadableStream<Uint8Array>({ type: "bytes", start(x) { c = x; } });
  const or = odd.getReader({ mode: "byob" });
  const closed = rejection(or.closed);
  const reading = rejection(or.read(new Uint16Array(1)));
  c!.enqueue(new Uint8Array([9]));
  try { c!.close(); } catch (e) { console.log("close", (e as Error).name); }
  console.log("odd", await reading, await closed, c!.byobRequest === null);
}
main();
