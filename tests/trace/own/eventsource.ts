// EventSource (WHATWG HTML §9.2 server-sent events) over real loopback against lith:http serve: event stream parsing
// (fields, comments, CR / LF / CRLF, BOM, chunks split inside a line and inside a UTF-8 sequence), Last-Event-ID on
// reconnection, the retry field, failing the connection (status, Content-Type), close(), and the network-error path.
// Node exposes EventSource only with --experimental-eventsource (the reference run passes it, @node-flags).
// @node-flags: --experimental-eventsource
import { serve } from "lith:http";

const enc = new TextEncoder();
const seen: string[] = [];
const counts = new Map<string, number>();

function body(parts: (string | Uint8Array)[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(c): void {
      for (const p of parts) c.enqueue(typeof p === "string" ? enc.encode(p) : p);
      c.close();
    },
  });
}
function stream(parts: (string | Uint8Array)[], type = "text/event-stream"): Response {
  return new Response(body(parts), { headers: { "content-type": type, "cache-control": "no-store" } });
}

let abandoned: () => void = () => {};
const hung = new Promise<string>((resolve) => { abandoned = () => resolve("aborted"); });

const accented = enc.encode("data: café \u{1f600}\n\n");

function handler(req: Request): Response {
  const path = req.url.slice(req.url.indexOf("/", 8));
  const n = (counts.get(path) ?? 0) + 1;
  counts.set(path, n);
  seen.push(path + " #" + n + " accept=" + req.headers.get("accept") + " last-event-id=" + req.headers.get("last-event-id"));
  switch (path) {
    case "/events":
      if (n === 1) {
        return stream([
          "﻿: a comment line\n", "retry: 10\n", "data: one\n\n",
          "data:two\ndata:  lines\n\n",
          "event: custom\ndata: named\nid: 7\n\n",
          "id: 8\n\n",
          "data: after-id\n\n",
          "data: crlf\r\n\r\n", "data: cr\r\r",
          "field-without-colon\n", "unknown: field\n", "data\n\n",
          "id: bad\u0000id\ndata: nul id ignored\n\n",
          "retry: soon\n", "retry: 1x\n", "data: da", "ta split\n", "\n",
          "data: split crlf\r", "\n\r\n",
          accented.subarray(0, 9), accented.subarray(9, 13), accented.subarray(13),
          "event: \ndata: empty event name\n\n",
          "id\ndata: id reset\n\n",
          "data: incomplete event is dropped",
        ]);
      }
      if (n === 2) return stream(["id: 9\ndata: reconnected\n\n"]);
      return new Response(null, { status: 204 });
    // a failed connection whose body never ends: the client aborts it
    case "/hang": return new Response(new ReadableStream<Uint8Array>({
      start(c): void { c.enqueue(enc.encode("x")); },
      cancel(): void { abandoned(); },
    }), { headers: { "content-type": "text/plain" } });
    case "/plain": return stream(["data: never\n\n"], "text/plain");
    case "/status": return new Response("data: never\n\n", { status: 500, headers: { "content-type": "text/event-stream" } });
    case "/charset": return stream(["data: charset ok\n\n"], "text/event-stream; charset=utf-8");
    // closing in the first message handler: no error and no reconnection when the body then ends
    case "/close": return stream(["data: first\n\n"]);
    default: return new Response("nope", { status: 404 });
  }
}

function describe(e: Event): string {
  if (e.type === "open" || e.type === "error") return e.type;
  const m = e as MessageEvent;
  return e.type + " " + JSON.stringify(m.data) + " id=" + JSON.stringify(m.lastEventId);
}

function run(url: string, setup: (es: EventSource, done: () => void) => void): Promise<void> {
  return new Promise<void>((resolve) => {
    const es = new EventSource(url);
    console.log("new", es.readyState, es.url === url, es.withCredentials);
    setup(es, () => {
      es.close();
      console.log("closed", es.readyState);
      resolve();
    });
  });
}

async function main(): Promise<void> {
  const server = await serve({ port: 0 }, handler);
  const base = "http://127.0.0.1:" + server.port;
  console.log(EventSource.CONNECTING, EventSource.OPEN, EventSource.CLOSED);

  await run(base + "/events", (es, done) => {
    es.onopen = (e: Event): void => console.log("onopen", es.readyState, describe(e));
    es.onmessage = (e: MessageEvent): void => {
      console.log("onmessage", describe(e), e.origin === base);
    };
    es.addEventListener("custom", (e: Event): void => console.log("custom listener", describe(e)));
    es.addEventListener("message", (e: Event): void => {
      if ((e as MessageEvent).data === "reconnected") console.log("listener saw reconnected", es.readyState);
    });
    es.onerror = (e: Event): void => {
      console.log("onerror", es.readyState, describe(e));
      if (es.readyState === EventSource.CLOSED) done();
    };
  });

  for (const path of ["/plain", "/status", "/hang"]) {
    await run(base + path, (es, done) => {
      es.onopen = (): void => console.log(path, "unexpected open");
      es.onmessage = (e: MessageEvent): void => console.log(path, "unexpected", describe(e));
      es.onerror = (): void => {
        console.log(path, "error", es.readyState);
        done();
      };
    });
  }

  await run(base + "/charset", (es, done) => {
    es.onmessage = (e: MessageEvent): void => {
      console.log("charset", describe(e));
      done();
    };
  });

  await run(base + "/close", (es, done) => {
    es.onmessage = (e: MessageEvent): void => {
      console.log("close", describe(e));
      es.close();
      console.log("after close", es.readyState);
      setTimeout(done, 50);
    };
    es.onerror = (): void => console.log("close: unexpected error", es.readyState);
  });

  try {
    new EventSource("http://[bad");
  } catch (e) {
    console.log("bad url", (e as DOMException).name);
  }

  let timer = 0;
  console.log("/hang", await Promise.race([hung, new Promise<string>((r) => { timer = setTimeout(r, 5000, "left open"); })]));
  clearTimeout(timer);
  await server.close();
  await server.finished;
  // nothing listens any more: a network error reconnects (CONNECTING), never fails
  await run(base + "/events", (es, done) => {
    es.onopen = (): void => console.log("unexpected open");
    es.onerror = (): void => {
      console.log("network error", es.readyState);
      done();
    };
  });

  for (const line of seen) console.log("server", line);
}
main();
