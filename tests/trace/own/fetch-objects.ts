// Headers, Request, Response without a network, against Node's.
function attempt(what: string, f: () => unknown): void {
  try {
    console.log(what, f());
  } catch (e) {
    console.log(what, "threw", (e as Error).name);
  }
}
function dump(h: Headers): string {
  let out = "";
  h.forEach((value: string, name: string): void => { out += name + "=" + value + ";"; });
  return out;
}

async function headers(): Promise<void> {
  const h = new Headers({ "Content-Type": "text/plain", "X-A": "1" });
  h.append("x-a", "2");
  h.append("Set-Cookie", "a=1");
  h.append("set-cookie", "b=2");
  h.append("B-Header", "  spaced\t ");
  console.log(dump(h), h.get("X-A"), h.get("missing"), h.has("CONTENT-TYPE"));
  console.log(h.getSetCookie().length, h.get("set-cookie"));
  h.set("x-a", "\r\n 3 \r\n");
  h.delete("content-type");
  console.log(dump(h));
  const keys: string[] = [];
  for (const k of h.keys()) keys.push(k);
  console.log(keys.join(","));
  const pairs: string[] = [];
  for (const [k, v] of h) pairs.push(k + ":" + v);
  console.log(pairs.join(","));
  console.log(dump(new Headers([["a", "1"], ["A", "2"]])), dump(new Headers(h)));
  attempt("bad name", () => new Headers({ "a b": "1" }));
  attempt("bad value", () => new Headers({ a: "x\ny" }));
  attempt("bad pair", () => new Headers([["a"] as unknown as [string, string]]));
  attempt("append bad", () => h.append("é", "1"));
}

async function responses(): Promise<void> {
  let rejected = false;
  try { new Request("https://u:p@example.org/"); } catch (e) { rejected = e instanceof TypeError; }
  let status = 0, redirectStatus = 0;
  try { status = new Response(null, { status: 65536 + 201.75 }).status; } catch (e) { if (!(e instanceof RangeError)) throw e; }
  try { redirectStatus = Response.redirect("https://example.org/", 65536 + 307.75).status; } catch (e) { if (!(e instanceof RangeError)) throw e; }
  if (!rejected || status !== 201 || redirectStatus !== 307) {
    throw new Error("credentials rejected=" + rejected + ", status=" + status + ", redirect=" + redirectStatus);
  }
  const r = new Response("héllo", { status: 201, statusText: "Made", headers: { "X-Y": "z" } });
  console.log(r.status, r.statusText, r.ok, r.type, r.url, r.redirected, r.bodyUsed, r.headers.get("content-type"), r.headers.get("x-y"));
  console.log(await r.text(), r.bodyUsed);
  try { await r.text(); } catch (e) { console.log((e as Error).name); }
  attempt("clone used", () => r.clone());

  const empty = new Response();
  console.log(empty.status, empty.ok, empty.body === null, await empty.text(), empty.bodyUsed);

  const bytes = await new Response(new Uint8Array([1, 2, 3])).bytes();
  console.log(bytes.length, bytes[2], await new Response(new Uint8Array([65, 66])).text());
  const buffer = await new Response("abc").arrayBuffer();
  console.log(buffer.byteLength, new Uint8Array(buffer)[1]);

  const j = Response.json({ a: 1, b: [true] }, { status: 202 });
  console.log(j.status, j.headers.get("content-type"), JSON.stringify(await j.json()));
  const j2 = Response.json(1, { headers: { "content-type": "x/y" } });
  console.log(j2.headers.get("content-type"));
  attempt("json undefined", () => Response.json(undefined));

  const redirect = Response.redirect("http://a.example/b", 307);
  console.log(redirect.status, redirect.headers.get("location"));
  attempt("immutable", () => redirect.headers.set("a", "b"));
  attempt("redirect status", () => Response.redirect("http://a.example/", 200));
  const error = Response.error();
  console.log(error.status, error.type, error.ok);

  attempt("status low", () => new Response(null, { status: 199 }));
  attempt("status high", () => new Response(null, { status: 600 }));
  attempt("null body status", () => new Response("x", { status: 204 }));
  console.log(new Response(null, { status: 204 }).status);

  // streams as bodies
  const s = new ReadableStream<Uint8Array>({
    start(c): void {
      c.enqueue(new TextEncoder().encode("from "));
      c.enqueue(new TextEncoder().encode("stream"));
      c.close();
    },
  });
  const viaStream = new Response(s);
  console.log(viaStream.headers.get("content-type"), s.locked, viaStream.body === s);
  const copy = viaStream.clone();
  console.log(await viaStream.text(), await copy.text(), viaStream.bodyUsed);

  // a body seen as a stream
  const rs = new Response("chunk");
  const body = rs.body!;
  console.log(rs.body === body, body.locked, rs.bodyUsed);
  const reader = body.getReader();
  const first = await reader.read();
  console.log(first.value!.length, rs.bodyUsed, body.locked);
  console.log((await reader.read()).done);
  reader.releaseLock();
  try { await rs.text(); } catch (e) { console.log((e as Error).name); }

  // after text(): used, and the stream is disturbed and locked
  const after = new Response("x");
  await after.text();
  console.log(after.bodyUsed, after.body!.locked);

  const locked = new ReadableStream<Uint8Array>();
  locked.getReader();
  attempt("locked stream", () => new Response(locked));

  // non-byte chunks
  const strings = new ReadableStream<string>({ start(c): void { c.enqueue("no"); c.close(); } });
  try { await new Response(strings as unknown as ReadableStream<Uint8Array>).text(); } catch (e) { console.log((e as Error).name); }

  const bad = new Response('{"a":');
  try { await bad.json(); } catch (e) { console.log((e as Error).name); }
}

async function requests(): Promise<void> {
  const r = new Request("HTTP://Example.COM", { method: "post", body: "data", headers: { "X-A": "b" } });
  console.log(r.url, r.method, r.redirect, r.bodyUsed, r.headers.get("content-type"), r.signal.aborted);
  const c = r.clone();
  console.log(await r.text(), await c.text(), r.bodyUsed, c.bodyUsed);
  attempt("clone used", () => r.clone());

  console.log(new Request("http://a.example/x?y#z").url, new Request("http://a.example?q").url);
  console.log(new Request("http://a/", { method: "patch" }).method, new Request("http://a/", { method: "Delete" }).method);
  attempt("relative", () => new Request("/x"));
  attempt("bad method", () => new Request("http://a/", { method: "a b" }));
  attempt("forbidden", () => new Request("http://a/", { method: "TRACE" }));
  attempt("get body", () => new Request("http://a/", { body: "x" }));
  attempt("head body", () => new Request("http://a/", { method: "HEAD", body: "x" }));
  attempt("no duplex", () => new Request("http://a/", { method: "POST", body: new ReadableStream<Uint8Array>() }));
  attempt("redirect", () => new Request("http://a/", { redirect: "x" as unknown as "follow" }));

  // the body moves to a new Request
  const from = new Request("http://a/", { method: "PUT", body: "moved" });
  const to = new Request(from);
  console.log(to.method, from.bodyUsed, await to.text());
  attempt("used input", () => new Request(from));

  // signals follow
  const ac = new AbortController();
  const s = new Request("http://a/", { signal: ac.signal });
  const s2 = new Request(s);
  console.log(s.signal.aborted, s.signal === ac.signal);
  ac.abort("why");
  console.log(s.signal.aborted, s.signal.reason, s2.signal.aborted, s2.signal.reason);
  try {
    await fetch("http://127.0.0.1:9/", { signal: AbortSignal.abort("pre") });
  } catch (e) {
    console.log(e);
  }
  try {
    await fetch("/relative");
  } catch (e) {
    console.log((e as Error).name);
  }
}

async function main(): Promise<void> {
  await headers();
  await responses();
  await requests();
}
main();
