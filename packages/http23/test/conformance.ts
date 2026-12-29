// What a handler and a client may rely on, on every carrier: the same handler and the same checks run over a Unix socket,
// stdio and QUIC (test/program/main.ts).
import type { Connection, Peer } from "@typelith/http23";
import { hrtime } from "lith:process";

export function equal(actual: unknown, expected: unknown, what: string): void {
  const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
  if (a !== e) throw new Error(what + ": expected " + e + ", got " + a);
}
export function check(condition: boolean, what: string): void {
  if (!condition) throw new Error(what);
}
export const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));
/** Fails instead of hanging. */
export async function within<T>(ms: number, what: string, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(what + ": nothing within " + ms + " ms")), ms); });
  try { return await Promise.race([work, late]); }
  finally { clearTimeout(timer); }
}
export async function until(what: string, condition: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if (await condition()) return;
    await sleep(10);
  }
  throw new Error(what + ": did not happen within 5 s");
}
export async function codeOf(work: Promise<unknown>): Promise<string> {
  try { await work; }
  catch (error) { return (error as { code?: string }).code ?? String(error); }
  return "no error";
}

class Coded extends Error {
  readonly code: string;
  constructor(code: string) {
    super("expected by the test");
    this.code = code;
  }
}

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

/** `size` bytes whose content depends on their position. */
export function pattern(offset: number, size: number): Uint8Array {
  const out = new Uint8Array(size);
  for (let i = 0; i < size; i++) out[i] = ((offset + i) * 31 + ((offset + i) >> 8)) & 255;
  return out;
}

/** Exchanges the peer cancelled, by path. */
const cancelled: Record<string, string> = {};
const paused = new Map<string, ReadableStreamDefaultReader<Uint8Array>>();
let breakBody = (): void => {};

export async function handler(request: Request, peer: Peer): Promise<Response> {
  const url = new URL(request.url);
  switch (url.pathname) {
    case "/hello": return new Response("hello " + (url.searchParams.get("name") ?? ""), { headers: { "x-kind": "greeting" } });
    case "/peer": {
      if (peer.kind !== "unix") return Response.json(peer);
      check(typeof peer.accepted === "bigint", "Unix accept time is a bigint");
      check(peer.accepted <= hrtime(), "accepted no later than the handler");
      return Response.json({ kind: peer.kind, uid: peer.uid, pid: peer.pid, accepted: String(peer.accepted) });
    }
    case "/echo": return new Response(request.body);
    case "/inspect": {
      const body = new Uint8Array(await request.arrayBuffer());
      return Response.json({ method: request.method, size: body.byteLength, a: request.headers.get("x-a"), latin: request.headers.get("x-latin"), type: request.headers.get("content-type") });
    }
    case "/cookies": {
      const headers = new Headers({ "x-cookie": request.headers.get("cookie") ?? "" });
      headers.append("set-cookie", "a=1");
      headers.append("set-cookie", "b=2");
      return new Response("", { headers });
    }
    case "/status": return new Response(null, { status: Number(url.searchParams.get("code")) });
    case "/empty": return new Response(null, { headers: { "content-length": "6" } });
    case "/forward": return new Response("ok", { headers: {
      "a-hop": "before", Connection: "X-Hop,\tA-HOP", "x-hop": "after", "x-end": "kept",
    } });
    case "/large": {
      const size = Number(url.searchParams.get("size"));
      let sent = 0;
      return new Response(new ReadableStream<Uint8Array>({
        pull(controller) {
          const n = Math.min(65536, size - sent);
          if (n === 0) return controller.close();
          controller.enqueue(pattern(sent, n));
          sent += n;
        },
      }));
    }
    case "/late": {
      // the head must arrive although the first byte never does until the request body has ended
      const text = request.text();
      return new Response(new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(bytes("got " + (await text).length));
          controller.close();
        },
      }));
    }
    case "/hang":
      return new Promise((_, reject) => request.signal.addEventListener("abort", () => {
        cancelled[url.search] = (request.signal.reason as { code?: string }).code ?? "";
        reject(request.signal.reason);
      }));
    case "/ticks": {
      let timer: ReturnType<typeof setInterval> | undefined;
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) { timer = setInterval(() => controller.enqueue(bytes("tick\n")), 5); },
        cancel(reason) {
          clearInterval(timer);
          cancelled[url.search] = (reason as { code?: string }).code ?? "";
        },
      }));
    }
    case "/cancelled": return new Response(cancelled[url.search] ?? "");
    case "/oversize": return new Response(null, { headers: { x: "x".repeat(32750) } });
    case "/throw": throw new Error("expected by the test");
    case "/break": {
      // The body fails when the client asks for it, after it has the head: resetting a QUIC stream drops what has not left yet.
      const asked = new Promise<void>(resolve => { breakBody = resolve; });
      let n = 0;
      return new Response(new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (n++ < 2) controller.enqueue(bytes("part"));
          else {
            await asked;
            controller.error(new Error("expected by the test"));
          }
        },
      }));
    }
    case "/break-now":
      breakBody();
      return new Response("");
    case "/many-headers": {
      const headers = new Headers();
      for (let i = 0; i < Number(url.searchParams.get("n")); i++) headers.set("x-" + i, "1");
      const body = url.searchParams.has("stream") ? new ReadableStream<Uint8Array>({
        start(controller) { controller.enqueue(bytes("part")); },
        cancel() { cancelled[url.search] = "stopped"; },
      }) : url.searchParams.has("text") ? "text" : null;
      return new Response(body, { headers });
    }
    case "/early": return new Response("no thanks", { status: 403 });
    case "/first": { // answers, and goes on reading the request
      const reader = request.body!.getReader();
      await reader.read();
      if (url.searchParams.has("bytes")) {
        paused.set(url.search, reader); // keep the receive window closed until the client has aborted
        return new Response("first");
      }
      void (async () => {
        try { while (!(await reader.read()).done); cancelled[url.search] = "ended"; }
        catch (error) { cancelled[url.search] = (error as { code?: string }).code ?? ""; }
      })();
      return new Response(url.searchParams.has("stream") ? new ReadableStream<Uint8Array>({
        async start(controller) { controller.enqueue(bytes("fi")); await sleep(20); controller.enqueue(bytes("rst")); controller.close(); },
      }) : "first");
    }
    case "/resume": {
      const reader = paused.get(url.search)!;
      paused.delete(url.search);
      return new Response(await codeOf((async () => { while (!(await reader.read()).done); })()));
    }
    default: return new Response("not found", { status: 404 });
  }
}

type Check = (connection: Connection) => Promise<void>;

export const checks: Record<string, Check> = {
  async "heads, small bodies and methods"(c) {
    const hello = await c.fetch("/hello?name=w%20x");
    equal([hello.status, hello.headers.get("x-kind"), await hello.text()], [200, "greeting", "hello w x"], "GET");
    const posted = await c.fetch("/inspect", { method: "POST", body: "caf\u00e9", headers: { "x-a": "1", "x-latin": "caf\u00e9" } });
    equal(await posted.json(), { method: "POST", size: 5, a: "1", latin: "caf\u00e9", type: "text/plain;charset=UTF-8" }, "POST");
    const patched = await c.fetch(new Request("http://localhost/inspect", { method: "PATCH", body: new Uint8Array(3) }));
    equal(await patched.json(), { method: "PATCH", size: 3, a: null, latin: null, type: null }, "a Request");
    const head = await c.fetch("/hello", { method: "HEAD" });
    equal([head.status, head.headers.get("x-kind"), head.body], [200, "greeting", null], "HEAD");
    const none = await c.fetch("/status?code=204");
    equal([none.status, none.body], [204, null], "204");
    equal((await c.fetch("/nowhere")).status, 404, "404");
  },
  async "repeated headers stay apart, cookies stay together"(c) {
    const response = await c.fetch("/cookies", { headers: { cookie: "x=1; y=2" } });
    equal([response.headers.get("x-cookie"), response.headers.getSetCookie()], ["x=1; y=2", ["a=1", "b=2"]], "cookies");
  },
  async "an empty replacement body corrects the copied length"(c) {
    const empty = await c.fetch("/empty");
    equal([empty.status, empty.headers.get("content-length"), await empty.text()], [200, "0", ""], "GET");
    const head = await c.fetch("/empty", { method: "HEAD" });
    equal([head.headers.get("content-length"), head.body], ["6", null], "HEAD");
  },
  async "forwarding removes fields named by Connection"(c) {
    const { headers } = await c.fetch("/forward");
    equal([headers.get("connection"), headers.get("a-hop"), headers.get("x-hop"), headers.get("x-end")],
      [null, null, null, "kept"], "connection options");
  },
  async "request and response bodies flow at the same time"(c) {
    const up = new TransformStream<Uint8Array, Uint8Array>();
    const writer = up.writable.getWriter();
    const response = await within(5000, "the head before the end of the request", c.fetch("/echo", { method: "POST", body: up.readable, duplex: "half" }));
    const reader = response.body!.getReader();
    for (let i = 0; i < 20; i++) {
      void writer.write(bytes("line " + i));
      const { value } = await within(5000, "echo " + i, reader.read());
      equal(new TextDecoder().decode(value), "line " + i, "echo");
    }
    await writer.close();
    equal((await within(5000, "the end", reader.read())).done, true, "half-close reaches the handler and comes back");
  },
  async "the head does not wait for the body, and the request may end after it"(c) {
    const up = new TransformStream<Uint8Array, Uint8Array>();
    const writer = up.writable.getWriter();
    const response = await within(5000, "the head", c.fetch("/late", { method: "POST", body: up.readable, duplex: "half" }));
    await writer.write(bytes("12345"));
    await writer.write(bytes("678"));
    await writer.close();
    equal(await within(5000, "the answer", response.text()), "got 8", "late body");
  },
  async "a large response arrives whole"(c) {
    const size = 5000003;
    const response = await c.fetch("/large?size=" + size);
    const reader = response.body!.getReader();
    let at = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const expected = pattern(at, value.byteLength);
      for (let i = 0; i < value.byteLength; i++) if (value[i] !== expected[i]) throw new Error("byte " + (at + i) + " differs");
      at += value.byteLength;
    }
    equal(at, size, "size");
  },
  async "a large request arrives whole"(c) {
    const body = pattern(0, 3000001);
    const echoed = new Uint8Array(await (await c.fetch("/echo", { method: "POST", body })).arrayBuffer());
    equal(echoed.byteLength, body.byteLength, "size");
    for (let i = 0; i < body.byteLength; i++) if (echoed[i] !== body[i]) throw new Error("byte " + i + " differs");
  },
  async "a pre-aborted fetch releases the request body"(c) {
    const reason = new Coded("MINE");
    const cancelled: unknown[] = [];
    const body = new ReadableStream<Uint8Array>({
      cancel(error) { cancelled.push(error); return new Promise<void>(() => {}); },
    });
    const request = new Request("https://example.org/echo", { method: "POST", body, duplex: "half" });
    const pending = c.fetch(request, { signal: AbortSignal.abort(reason) });
    const error = await within(5000, "pre-aborted fetch", pending.catch((e: unknown) => e));
    check(error === reason, "rejected with the signal reason");
    equal(cancelled.length, 1, "one cancellation");
    check(cancelled[0] === reason, "cancelled with the signal reason");
    check(!body.locked, "released the original reader");
  },
  async "aborting before the head reaches the handler's signal"(c) {
    const abort = new AbortController();
    const pending = c.fetch("/hang?a", { signal: abort.signal });
    const settled = codeOf(pending);
    await sleep(50);
    const reason = new Coded("MINE");
    abort.abort(reason);
    equal(await within(5000, "the abort", settled), "MINE", "the caller sees its own reason");
    await until("the handler's abort", async () => await (await c.fetch("/cancelled?a")).text() === "E_RESET");
  },
  async "body null inherits an idle upload that can still be aborted"(c) {
    let stopped = false;
    const body = new ReadableStream<Uint8Array>({ cancel() { stopped = true; } });
    const request = new Request("http://localhost/hang?inherited", { method: "POST", body, duplex: "half" });
    const abort = new AbortController();
    const pending = codeOf(c.fetch(request, { body: null, signal: abort.signal }));
    await sleep(20);
    abort.abort(new Coded("INHERITED"));
    equal(await within(5000, "the abort", pending), "INHERITED", "the caller's reason");
    await until("the inherited upload stops", () => stopped && !body.locked);
  },
  async "cancelling a response stops the handler's stream"(c) {
    const response = await c.fetch("/ticks?b");
    const reader = response.body!.getReader();
    await reader.read();
    await reader.cancel();
    await until("the source's cancel", async () => await (await c.fetch("/cancelled?b")).text() === "E_RESET");
  },
  async "aborting during the response fails the read with the reason"(c) {
    const abort = new AbortController();
    const response = await c.fetch("/ticks?c", { signal: abort.signal });
    const reader = response.body!.getReader();
    await reader.read();
    const reason = new Coded("MINE");
    const failure = codeOf((async () => { for (;;) if ((await reader.read()).done) return; })());
    abort.abort(reason);
    equal(await within(5000, "the read", failure), "MINE", "the read's reason");
    await until("the source's cancel", async () => await (await c.fetch("/cancelled?c")).text() === "E_RESET");
  },
  async "a failing handler answers 500, a failing body resets"(c) {
    equal((await c.fetch("/throw")).status, 500, "500");
    equal((await c.fetch("/oversize")).status, 500, "invalid response headers");
    const broken = await c.fetch("/break");
    equal(broken.status, 200, "the head was sent before");
    await (await c.fetch("/break-now")).text();
    equal(await codeOf(broken.text()), "E_RESET", "the reader learns that the body is incomplete");
  },
  async "a head that cannot be sent answers 500"(c) {
    equal((await c.fetch("/many-headers?n=100")).headers.get("x-99"), "1", "100 headers");
    for (const what of ["none", "text", "stream"]) equal((await within(5000, what, c.fetch("/many-headers?n=129&" + what))).status, 500, what);
    await until("the body's cancel", async () => await (await c.fetch("/cancelled?n=129&stream")).text() === "stopped");
  },
  async "a failing request body fails the fetch with its reason"(c) {
    const reason = new Coded("SOURCE");
    const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes("x")); }, pull(controller) { controller.error(reason); } });
    equal(await codeOf(c.fetch("/inspect", { method: "POST", body, duplex: "half" })), "SOURCE", "the source's error");
  },
  async "a response may ignore the request body"(c) {
    let stopped = false;
    const body = new ReadableStream<Uint8Array>({ pull(controller) { controller.enqueue(new Uint8Array(65536)); }, cancel() { stopped = true; } });
    const response = await within(5000, "the answer", c.fetch("/early", { method: "POST", body, duplex: "half" }));
    equal([response.status, await response.text()], [403, "no thanks"], "the answer");
    await until("the upload stops", () => stopped);
  },
  async "aborting after the response stops the rest of the request"(c) {
    for (const what of ["whole", "stream"]) {
      const abort = new AbortController();
      let stopped = false;
      const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes("x")); }, cancel() { stopped = true; } });
      const response = await within(5000, what, c.fetch("/first?" + what, { method: "POST", body, duplex: "half", signal: abort.signal }));
      equal(await within(5000, what, response.text()), "first", what);
      await sleep(20);
      equal(stopped, false, "the request goes on");
      abort.abort(new Coded("MINE"));
      await until("the source's cancel", () => stopped);
      await until("the handler's read", async () => await (await c.fetch("/cancelled?" + what)).text() === "E_RESET");
    }
  },
  async "aborting after the response stops a buffered upload"(c) {
    const abort = new AbortController();
    const response = await c.fetch("/first?bytes", { method: "POST", body: new Uint8Array(8 << 20), signal: abort.signal });
    equal(await response.text(), "first", "early response");
    abort.abort(new Coded("MINE"));
    equal(await (await c.fetch("/resume?bytes")).text(), "E_RESET", "buffered reset");
  },
  async "1000 requests at once"(c) {
    const answers = await within(30000, "1000 requests", Promise.all(Array.from({ length: 1000 }, async (_, i) => (await c.fetch("/hello?name=" + i)).text())));
    answers.forEach((text, i) => equal(text, "hello " + i, "answer " + i));
  },
};

/** Runs every check on one connection, which must survive all of them. */
export async function conformance(connection: Connection, report: (name: string) => void): Promise<void> {
  for (const name of Object.keys(checks)) {
    try { await within(60000, "the check", checks[name]!(connection)); }
    catch (error) { throw new Error(name + ": " + (error instanceof Error ? error.message : String(error))); }
    report(name);
  }
  equal(connection.state, "open", "the connection after all checks");
}
