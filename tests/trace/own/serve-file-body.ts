// A file as a response body over real loopback, against Node's fetch and a node:http adapter.
// Truth: Node 26 Blob slice semantics for the bytes (a sliced or nested-sliced file is the same bytes as slicing the file's
// content); RFC 9110 15.6.1 for a failure before the response head is sent (nothing is committed: a 500 is still possible).
import { serve } from "lith:http";
import { file, mkdirSync, rmSync, writeFileSync } from "lith:fs";

const dir = "out/tmp/serve-file-body/";
const data = new Uint8Array(200000);
for (let i = 0; i < data.length; i++) data[i] = (i * 31 + (i >> 8)) & 255;

function sum(bytes: Uint8Array): number {
  let s = 0;
  for (let i = 0; i < bytes.length; i++) s = (s * 33 + bytes[i]!) % 1000003;
  return s;
}

async function handler(req: Request): Promise<Response> {
  const path = req.url.slice(req.url.indexOf("/", 8));
  const f = file(dir + "data.bin");
  switch (path) {
    case "/whole": return new Response(f);
    case "/slice": return new Response(f.slice(1000, 150000));
    case "/slice-neg": return new Response(f.slice(-5000));
    case "/slice-nested": return new Response(f.slice(10, -10).slice(5, 70000).slice(-60000, -7));
    case "/slice-empty": return new Response(f.slice(500, 500));
    case "/slice-past-end": return new Response(f.slice(199990, 999999));
    case "/dir": return new Response(file(dir));
    case "/dir-slice": return new Response(file(dir).slice(0, 10));
    case "/missing": return new Response(file(dir + "missing.bin"));
    case "/missing-slice": return new Response(file(dir + "missing.bin").slice(2, 9));
    default: return new Response("nope", { status: 404 });
  }
}

async function main(): Promise<void> {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(dir + "data.bin", data);
  const server = await serve({ port: 0 }, handler);
  const base = "http://127.0.0.1:" + server.port;
  try {
    // nested: (10, -10) is [10, 199990); (5, 70000) is [15, 70010); (-60000, -7) is [10010, 70003)
    for (const [route, from, to] of [
      ["/whole", 0, 200000], ["/slice", 1000, 150000], ["/slice-neg", 195000, 200000],
      ["/slice-nested", 10010, 70003], ["/slice-empty", 0, 0], ["/slice-past-end", 199990, 200000],
    ] as [string, number, number][]) {
      const r = await fetch(base + route);
      const bytes = await r.bytes();
      const expected = data.subarray(from, to);
      console.log(route, r.status, bytes.length, sum(bytes) === sum(expected), bytes.length === expected.length);
    }
    // nothing is committed yet: a directory or a missing file is a 500, not a hung or half-written response
    for (const route of ["/dir", "/dir-slice", "/missing", "/missing-slice"]) {
      const r = await fetch(base + route);
      console.log(route, r.status, await r.text());
    }
    // the server survives all of it
    console.log((await fetch(base + "/slice-empty")).status);
  } finally {
    await server.close({ force: true });
    rmSync(dir, { recursive: true, force: true });
  }
}
main();
