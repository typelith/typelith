// Loopback figures between two processes: `bench-server <path>` serves a Unix socket and QUIC, `bench-client <path> <port>`
// measures both. Run by test/bench.mjs.
import { connect, generateIdentity, listenLocal, listenQuic, local, quic, serve, stdio, streams, type Connection, type HttpTransport } from "@typelith/http23";
import * as process from "lith:process";
import { equal, sleep } from "../conformance.js";

const CHUNK = new Uint8Array(65536);

/** `size` bytes, a multiple of 64 KiB, in one buffer that is sent again and again. */
function zeros(size: number): ReadableStream<Uint8Array> {
  let left = size;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (left <= 0) return controller.close();
      controller.enqueue(CHUNK);
      left -= CHUNK.byteLength;
    },
  });
}
async function count(body: ReadableStream<Uint8Array>): Promise<number> {
  let size = 0;
  for await (const chunk of body) size += chunk.byteLength;
  return size;
}

async function handler(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === "/get") return new Response(zeros(Number(url.searchParams.get("size"))));
  // stays open after its first bytes
  if (url.pathname === "/hold") return new Response(new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(16)); } }));
  if (url.pathname === "/put") return new Response(String(await count(request.body!)));
  return new Response("hello");
}

/** From nothing to the first answer: connecting, and one small request. */
async function handshakes(name: string, to: () => HttpTransport): Promise<void> {
  const times: number[] = [];
  for (let i = 0; i < 300; i++) {
    const start = performance.now();
    const c = await connect(to());
    times.push(performance.now() - start);
    await (await c.fetch("/hello")).text();
    await c.close();
  }
  times.sort((a, b) => a - b);
  console.log(name + ": handshake p50 " + (times[150]! * 1000).toFixed(0) + " us, p99 " + (times[297]! * 1000).toFixed(0) + " us");
}

async function measure(name: string, c: Connection): Promise<void> {
  const size = 512 * 1024 * 1024;
  const rate = (from: number): string => (size / 1e6 / ((performance.now() - from) / 1000)).toFixed(0);
  let from = performance.now();
  equal(await count((await c.fetch("/get?size=" + size)).body!), size, "download");
  const down = rate(from);
  from = performance.now();
  equal(await (await c.fetch("/put", { method: "POST", body: zeros(size), duplex: "half" })).text(), String(size), "upload");
  const up = rate(from);

  const one = async (): Promise<number> => {
    const start = performance.now();
    await (await c.fetch("/hello")).text();
    return performance.now() - start;
  };
  for (let i = 0; i < 1000; i++) await one();
  const times: number[] = [];
  for (let i = 0; i < 5000; i++) times.push(await one());
  times.sort((a, b) => a - b);
  const at = (q: number): string => (times[Math.floor(times.length * q)]! * 1000).toFixed(0);

  const many = async (total: number, width: number, work: () => Promise<unknown>): Promise<string> => {
    let left = total;
    const start = performance.now();
    await Promise.all(Array.from({ length: width }, async () => { while (left-- > 0) await work(); }));
    return (total / ((performance.now() - start) / 1000)).toFixed(0) + " with " + width + " at a time";
  };
  const upload = async (): Promise<void> => { equal(await (await c.fetch("/put", { method: "POST", body: CHUNK })).text(), "65536", "upload"); };
  const rates = [await many(10000, 64, one), await many(10000, 512, one), await many(10000, 1000, one)];
  const uploads = [await many(3000, 64, upload), await many(3000, 512, upload), await many(3000, 1000, upload)];
  console.log(name + ": down " + down + " MB/s, up " + up + " MB/s; small request p50 " + at(0.5) + " us, p99 " + at(0.99) + " us; requests/s: " + rates.join(", ") + "; of 64 KiB: " + uploads.join(", "));
}

export const bench: Record<string, (args: string[]) => Promise<void>> = {
  async "bench-server"([path = "", most = "128"]) {
    const limits = { maxStreams: Number(most) };
    const udp = await listenQuic({ identity: generateIdentity(), clients: "any" });
    const servers = [serve(await listenLocal(path), handler, limits), serve(udp, handler, limits)];
    process.onSignal("SIGTERM", () => { for (const s of servers) void s.close({ force: true }); });
    console.log("ready " + udp.port);
    await Promise.all(servers.map(s => s.finished));
  },
  async "bench-client"([path = "", port = ""]) {
    await handshakes("HTTP/2, Unix socket", () => local(path));
    const h2 = await connect(local(path));
    await measure("HTTP/2, Unix socket", h2);
    await h2.close();
    const door = (): HttpTransport => quic({ host: "127.0.0.1", port: Number(port), fingerprint: null });
    await handshakes("HTTP/3, UDP loopback", door);
    const h3 = await connect(door());
    await measure("HTTP/3, UDP loopback", h3);
    await h3.close();
  },

  async "bench-stdio-server"() { await serve(await stdio(), handler).finished; },
  async "bench-stdio"() {
    const start = performance.now();
    const child = process.spawn(process.execPath, ["bench-stdio-server"], { stdio: ["pipe", "pipe", "inherit"] });
    const c = await connect(streams({ readable: child.stdout!, writable: child.stdin! }));
    console.log("HTTP/2, a child's stdio: starting the process and connecting " + (performance.now() - start).toFixed(1) + " ms");
    await measure("HTTP/2, a child's stdio", c);
    await c.close();
  },

  /** Holds `count` streams open: idle ones, or responses of 1 MB nobody reads. */
  async "bench-streams"([carrier = "", to = "", kind = "", count = ""]) {
    const c = await connect(carrier === "quic" ? quic({ host: "127.0.0.1", port: Number(to), fingerprint: null }) : local(to));
    await (await c.fetch("/hello")).text();
    console.log("ready");
    const held = Array.from({ length: Number(count) }, () => c.fetch(kind === "idle" ? "/hold" : "/get?size=1048576"));
    // on QUIC the unread ones fill the connection window, and the later heads do not come
    if (kind === "idle") for (const r of await Promise.all(held)) await r.body!.getReader().read();
    else for (const r of held) r.catch(() => {});
    await sleep(2000);
    console.log("open");
    await sleep(3000);
    // dropped responses would be cancelled
    let arrived = 0;
    for (const r of held) void r.then(() => { arrived++; }, () => {});
    await sleep(10);
    console.log(arrived + " heads arrived");
    await c.close({ force: true });
  },
};
