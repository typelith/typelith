// The headers of a received request, forwarded by a fetch that is redirected.
import { serve } from "lith:http";

const target = await serve({ port: 0 }, (req) => new Response(["x-trace-id", "authorization", "content-type"].map((n) => n + "=" + String(req.headers.get(n))).join(" ") + " " + req.method));
const hop = await serve({ port: 0 }, (req) => {
  const path = new URL(req.url).pathname;
  if (path === "/same") return new Response(null, { status: 303, headers: { location: "/end" } });
  if (path === "/other") return new Response(null, { status: 302, headers: { location: `http://127.0.0.1:${target.port}/` } });
  return new Response(["x-trace-id", "authorization", "content-type"].map((n) => n + "=" + String(req.headers.get(n))).join(" ") + " " + req.method);
});
const proxy = await serve({ port: 0 }, async (req) => {
  const headers = new Headers(req.headers);
  for (const n of ["host", "connection", "content-length", "transfer-encoding"]) if (req.url.endsWith("?read")) headers.delete(n);
  const url = new URL(req.url);
  const r = await fetch(`http://127.0.0.1:${hop.port}${url.pathname}`, { method: url.pathname === "/same" ? "POST" : "GET", headers });
  return new Response(await r.text());
});
for (const path of ["/same", "/same?read", "/other", "/other?read"]) {
  const r = await fetch(`http://127.0.0.1:${proxy.port}${path}`, { headers: { "x-trace-id": "t1", authorization: "secret", "content-type": "text/plain" } });
  console.log(path, await r.text());
}
for (const s of [proxy, hop, target]) await s.close({ force: true });
