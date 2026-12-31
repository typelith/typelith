import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { caseBinary } from "../../compiler/test/support/case-binary.mjs";

// HTTP/2 between the server and the client of lith:http, on this machine.
const pem = readFileSync(new URL("../../../crates/lith-io/tests/fixtures/tls/localhost-initial.pem", import.meta.url), "utf8");
const at = pem.indexOf("-----BEGIN CERTIFICATE-----");
const identity = `const key = ${JSON.stringify(pem.slice(0, at))}, cert = ${JSON.stringify(pem.slice(at))};`;

// `transport` is an expression for what the fetcher talks to.
const program = (tls, client, transport = `{ hostname: "127.0.0.1", port: server.port }`) => `
  import { createFetcher, serve } from "lith:http";
  import { connect } from "lith:sockets";
  ${identity}
  async function main(): Promise<void> {
    const server = await serve({ port: 0, ${tls ? "tls: { cert, key }, " : ""}fetch: async (request, info) =>
      new Response(info.protocol + " " + request.method + " " + new URL(request.url).pathname + " " + await request.text()) });
    const fetcher = createFetcher(${transport}, ${client});
    console.log(await fetcher.protocol);
    console.log(await (await fetcher.fetch("/a", { method: "POST", body: "body" })).text());
    await fetcher.close();
    await server.close();
  }
  export function run(): void { main(); }
`;

const programs = caseBinary({
  // The client leaves in the middle of an answer that never ends, and then for good
  leaves: `
    import { createFetcher, serve } from "lith:http";
    import { connect, listen } from "lith:sockets";
    async function main(): Promise<void> {
      const listener = listen({ hostname: "127.0.0.1", port: 0 });
      const accepted = listener.accept();
      const fetcher = createFetcher(connect({ hostname: "127.0.0.1", port: listener.port }), { protocol: "h2" });
      let gone = 0;
      const server = await serve({ stream: await accepted, protocol: "h2", fetch: request => {
        request.signal.addEventListener("abort", () => { gone++; });
        return new Response(new ReadableStream<Uint8Array>({ async pull(c) { await new Promise<void>(done => { setTimeout(done, 5); }); c.enqueue(new Uint8Array(1000)); } }));
      } });
      const left = await fetcher.fetch("/left"), reader = left.body!.getReader();
      await reader.read();
      await reader.cancel(new Error("enough"));
      const open = (await fetcher.fetch("/open")).body!.getReader();
      await open.read();
      const cut = open.read().then(async () => { for (;;) if ((await open.read()).done) return "whole"; }).catch(() => "cut");
      await fetcher.close();
      console.log(await cut);
      console.log(await server.finished.then(() => "finished", (e: unknown) => String(e)));
      console.log(gone);
      await listener.close();
    }
    export function run(): void { main(); }
  `,
  tls: program(true, `{ tls: true, serverName: "localhost", ca: cert }`),
  cleartext: program(false, `{ protocol: "h2" }`),
  // no `ca` anywhere: only the roots of the program
  roots: `
    import { serve } from "lith:http";
    ${identity}
    async function main(): Promise<void> {
      const server = await serve({ port: 0, tls: { cert, key }, fetch: () => new Response("trusted") });
      console.log(await fetch("https://localhost:" + String(server.port)).then((r) => r.text(), () => "refused"));
      await server.close();
    }
    export function run(): void { main(); }
  `,
  socket: program(true, `{ serverName: "localhost" }`,
    `connect({ hostname: "127.0.0.1", port: server.port }, { secureTransport: "on", serverName: "localhost", ca: cert, alpn: ["h2"] })`),
});

for (const [name, what] of [["tls", "negotiates HTTP/2 over TLS"], ["cleartext", "speaks HTTP/2 without TLS when asked to"], ["socket", "speaks HTTP/2 over a socket of lith:sockets"]]) {
  test(what, () => assert.deepEqual(programs.run(name, { timeout: 30000 }).trimEnd().split("\n"), ["h2", "h2 POST /a body"]));
}

test("trusts the certificates of NODE_EXTRA_CA_CERTS beside the built-in roots", () => {
  const under = (file) => {
    const env = { ...process.env, NODE_EXTRA_CA_CERTS: file };
    const { stdout, stderr } = spawnSync(programs.exe("roots"), ["roots"], { env, encoding: "utf8", timeout: 30000 });
    return [stdout.trim(), stderr.trim()];
  };
  assert.deepEqual(under(""), ["refused", ""]);
  assert.deepEqual(under(fileURLToPath(new URL("../../../crates/lith-io/tests/fixtures/tls/localhost-initial.pem", import.meta.url))), ["trusted", ""]);
  const [answer, warning] = under("/no/such.pem");
  assert.equal(answer, "refused");
  assert.match(warning, /^Warning: Ignoring extra certs from `\/no\/such\.pem`, load failed: /);
});

test("a client that leaves is no fault: nothing on stderr, and the server of its connection finishes", () => {
  const { stdout, stderr } = spawnSync(programs.exe("leaves"), ["leaves"], { encoding: "utf8", timeout: 30000 });
  assert.deepEqual([stdout.trim().split("\n"), stderr], [["cut", "finished", "2"], ""]);
});
