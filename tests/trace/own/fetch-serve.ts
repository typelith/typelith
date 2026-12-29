// fetch and serve over real loopback, against Node's fetch and a node:http adapter.
import { serve } from "lith:http";

let finishAbortBody = (): void => {};

function textStream(parts: string[]): ReadableStream<Uint8Array> {
  let i = 0;
  return new ReadableStream<Uint8Array>({
    pull(c): void {
      if (i === parts.length) c.close();
      else c.enqueue(new TextEncoder().encode(parts[i++]!));
    },
  });
}

async function handler(req: Request): Promise<Response> {
  const path = req.url.slice(req.url.indexOf("/", 8));
  switch (path) {
    case "/text": return new Response("hello");
    case "/json": return Response.json({ method: req.method, seen: req.headers.get("x-test") });
    case "/echo": return new Response(await req.text(), { status: 201 });
    case "/window": {
      const padded = new TextEncoder().encode("!window?");
      return new Response(padded.subarray(1, padded.length - 1));
    }
    case "/stream": return new Response(textStream(["a", "bc", "def"]), { headers: { "content-type": "x/stream" } });
    case "/pipe": return new Response(req.body);
    case "/empty": return new Response(null, { status: 204 });
    case "/big": return new Response(new Uint8Array(300000).fill(7));
    case "/abort": return new Response(new ReadableStream<Uint8Array>({
      start(c): void {
        c.enqueue(new Uint8Array(1));
        // Hold the body open until the client has observed the abort.
        finishAbortBody = (): void => c.close();
      },
      cancel(): void { finishAbortBody = (): void => {}; },
    }));
    case "/throw": throw new Error("boom");
    case "/cookies": {
      const h = new Headers();
      h.append("set-cookie", "a=1");
      h.append("set-cookie", "b=2");
      return new Response("c", { headers: h });
    }
    case "/moved": return Response.redirect("http://" + req.headers.get("host") + "/text", 302);
    case "/seeother": return new Response(null, { status: 303, headers: { location: "/json" } });
    case "/loop": return new Response(null, { status: 302, headers: { location: "/loop" } });
    default: return new Response("nope", { status: 404 });
  }
}

async function main(): Promise<void> {
  const server = await serve({ port: 0 }, handler);
  const base = "http://127.0.0.1:" + server.port;
  console.log(server.address, server.port > 0);

  const text = await fetch(base + "/text");
  console.log(text.status, text.statusText, text.ok, text.type, text.url === base + "/text", text.redirected, text.headers.get("content-type"));
  console.log(await text.text(), text.bodyUsed);

  const json = await fetch(base + "/json", { method: "POST", headers: { "X-Test": "yes" }, body: "ignored" });
  console.log(JSON.stringify(await json.json()));

  const echo = await fetch(base + "/echo", { method: "PUT", body: new TextEncoder().encode("bytes in") });
  console.log(echo.status, await echo.text());
  console.log(await (await fetch(base + "/window")).text());

  // a streamed response, read through a reader
  const stream = await fetch(base + "/stream");
  console.log(stream.headers.get("content-type"));
  let all = "";
  for await (const chunk of stream.body!.pipeThrough(new TextDecoderStream())) all += chunk;
  console.log(all);

  // a request body streamed back
  const piped = await fetch(base + "/pipe", { method: "POST", body: textStream(["x", "yz"]), duplex: "half" });
  console.log(await piped.text());

  const empty = await fetch(base + "/empty");
  console.log(empty.status, empty.body === null, await empty.text());

  const head = await fetch(base + "/text", { method: "HEAD" });
  console.log(head.status, await head.text());

  const big = await fetch(base + "/big");
  const bytes = await big.bytes();
  console.log(bytes.length, bytes[299999]);

  // a big body read chunk by chunk; the clone sees it too
  const big2 = await fetch(base + "/big");
  const copy = big2.clone();
  let n = 0;
  for await (const chunk of big2.body!) n += chunk.length;
  console.log(n, (await copy.arrayBuffer()).byteLength);

  const failed = await fetch(base + "/throw");
  console.log(failed.status, await failed.text());
  const missing = await fetch(base + "/nowhere");
  console.log(missing.status, missing.ok, await missing.text());

  const cookies = await fetch(base + "/cookies");
  console.log(cookies.headers.getSetCookie().join("|"));

  // redirects
  const moved = await fetch(base + "/moved");
  console.log(moved.status, moved.redirected, moved.url === base + "/text", await moved.text());
  const other = await fetch(base + "/seeother", { method: "POST", body: "x" });
  console.log(other.status, JSON.stringify(await other.json()));
  const manual = await fetch(base + "/moved", { redirect: "manual" });
  console.log(manual.status, manual.redirected, manual.headers.get("location") === base + "/text");
  try { await fetch(base + "/moved", { redirect: "error" }); } catch (e) { console.log((e as Error).name); }
  try { await fetch(base + "/loop"); } catch (e) { console.log((e as Error).name); }

  // cancelling a body; aborting during a body
  const canceled = await fetch(base + "/big");
  await canceled.body!.cancel("enough");
  console.log(canceled.bodyUsed);
  const ac = new AbortController();
  const aborted = await fetch(base + "/abort", { signal: ac.signal });
  const reader = aborted.body!.getReader();
  await reader.read();
  const pending = reader.read();
  ac.abort("stop");
  try {
    await pending;
    console.log("done");
  } catch (e) {
    console.log(e);
  } finally {
    finishAbortBody();
  }

  await server.close();
  await server.finished;
  try {
    await fetch(base + "/text");
  } catch (e) {
    console.log((e as Error).name, (e as Error).message);
  }
  console.log("closed");
}
main();
