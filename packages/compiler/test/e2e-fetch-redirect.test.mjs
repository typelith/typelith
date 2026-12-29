// Inspect both hops on the wire, including Host and Proxy-Authorization.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { buildProgram } from "./support/build-program.mjs";

const root = resolve(import.meta.dirname, "../../..");
const cases = [
  [301, "POST", "GET"], [302, "POST", "GET"], [301, "PUT", "PUT"], [302, "DELETE", "DELETE"],
  [303, "PUT", "GET"], [303, "HEAD", "HEAD"], [307, "POST", "POST"], [308, "PUT", "PUT"], [308, "PATCH", "PATCH"],
];
const relatives = ["../b", "?v=2", "#sec"];

test("fetch resolves Location, drops cross-origin credentials and replays only reusable bodies", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "lith-redirect-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const seen = [];
  let fragmentFollow = false;
  async function listen() {
    const server = createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      const { method, url, headers } = req;
      seen.push([method, url, body, headers.authorization, headers.cookie, headers["proxy-authorization"],
        headers.host, headers["content-type"], headers["content-language"], headers["x-keep"]]);
      const location = headers["x-location"];
      if (url === "/start/a?v=1" && !fragmentFollow) {
        fragmentFollow = location === "#sec";
        res.writeHead(Number(headers["x-status"]), { location });
      } else fragmentFollow = false;
      res.end("ok");
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    t.after(() => server.close());
    return "127.0.0.1:" + server.address().port;
  }
  const source = await listen(), target = await listen();
  const base = "http://" + source + "/start/a?v=1";
  const dest = "http://" + target + "/end";
  const calls = [];
  const expected = [];
  const initial = (method, body) => [method, "/start/a?v=1", body, "auth", "cookie", "proxy", source, "text/plain", "en", "yes"];
  for (const [status, method, next] of cases) {
    calls.push(`await send(${status}, "${method}", "${dest}", false);`);
    const body = method === "HEAD" ? "" : "payload";
    expected.push(initial(method, body), [next, "/end", next === "GET" ? "" : body, undefined, undefined, undefined,
      target, next === "GET" ? undefined : "text/plain", next === "GET" ? undefined : "en", "yes"]);
  }
  for (const location of relatives) {
    calls.push(`await send(302, "GET", "${location}", false);`);
    const url = new URL(location, base);
    const follow = initial("GET", "");
    follow[1] = url.pathname + url.search;
    expected.push(initial("GET", ""), follow);
  }
  for (const status of [307, 308]) {
    calls.push(`await send(${status}, "PUT", "${dest}", true);`);
    expected.push(initial("PUT", "payload"));
  }
  const entry = join(dir, "main.ts");
  writeFileSync(entry, `
    async function send(status: number, method: string, location: string, once: boolean): Promise<void> {
      const headers = new Headers();
      headers.set("Authorization", "auth");
      headers.set("Cookie", "cookie");
      headers.set("Proxy-Authorization", "proxy");
      headers.set("Host", "${source}");
      headers.set("Content-Type", "text/plain");
      headers.set("Content-Language", "en");
      headers.set("X-Keep", "yes");
      headers.set("X-Status", String(status));
      headers.set("X-Location", location);
      try {
        const body = once ? new ReadableStream<Uint8Array>({
          start(c): void { c.enqueue(new TextEncoder().encode("payload")); c.close(); }
        }) : method === "HEAD" || method === "GET" ? null : "payload";
        const request = new Request("${base}", { method, headers, body, duplex: "half" });
        // Materializing a byte-backed body before cloning must preserve its source.
        const r = await fetch(method === "PATCH" && request.body !== null ? request.clone() : request);
        await r.text();
        console.log(r.url);
      } catch (e) { console.log((e as Error).name); }
    }
    async function main(): Promise<void> {
      console.log(new Request("https://Example.COM:443").url);
      console.log(Response.redirect("https://example.com").headers.get("location"));
      ${calls.join("\n")}
    }
    main();
  `);
  const exe = join(dir, "client");
  for (const mode of ["--dev", "--release"]) {
    seen.length = 0;
    buildProgram([mode, entry, "-o", exe], { cwd: root });
    const { stdout } = await promisify(execFile)(exe, [], { timeout: 30000 });
    assert.deepEqual(seen, expected);
    assert.deepEqual(stdout.trim().split("\n"), ["https://example.com/", "https://example.com/",
      ...cases.map(() => dest), ...relatives.map(loc => new URL(loc, base).href.split("#")[0]), "TypeError", "TypeError"]);
  }
});
