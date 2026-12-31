import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { connect } from "node:net";
import test from "node:test";
import { caseBinary } from "../../compiler/test/support/case-binary.mjs";

// A peer that resets its connection is an ordinary event for a server. It must not end the program.
const programs = caseBinary({
  server: `
    import { serve, upgradeWebSocket } from "lith:http";
    import { listen, type Socket } from "lith:sockets";
    async function echo(socket: Socket): Promise<void> {
      const reader = socket.readable.getReader(), writer = socket.writable.getWriter();
      for (let item = await reader.read(); !item.done; item = await reader.read()) await writer.write(item.value);
      await socket.close();
    }
    async function main(): Promise<void> {
      const listener = listen({ hostname: "127.0.0.1", port: 0 });
      const server = await serve({ port: 0, fetch: async request => {
        const path = new URL(request.url).pathname;
        if (path === "/upload") return new Response(await request.text());
        if (path === "/download") return new Response(new ReadableStream<Uint8Array>({
          pull(controller): void { controller.enqueue(new Uint8Array(65536)); },
        }));
        if (path === "/ws") {
          const { socket, response } = upgradeWebSocket(request);
          socket.onmessage = event => socket.send(String(event.data));
          return response;
        }
        return new Response("alive");
      } });
      console.log(server.port, listener.port);
      for (;;) echo(await listener.accept()).catch(() => {});
    }
    export function run(): void { main(); }
  `,
});

/** Sends `head`, waits for an answer if one is due, and ends the connection with a reset. */
async function reset(port, head, answered) {
  const socket = connect(port, "127.0.0.1");
  socket.on("error", () => {});
  await once(socket, "connect");
  socket.write(head);
  if (answered) await once(socket, "data");
  else await new Promise(done => setTimeout(done, 100));
  socket.resetAndDestroy();
}

const upgrade = "GET /ws HTTP/1.1\r\nHost: a\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n" +
  "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n";

test("a server outlives clients that reset a request, a response body, a WebSocket and a socket", { timeout: 60000 }, async t => {
  const child = spawn(programs.exe("server"), ["server"], { stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => child.kill("SIGKILL"));
  let stderr = "";
  child.stderr.on("data", chunk => { stderr += chunk; });
  const [line] = await once(child.stdout, "data");
  const [http, tcp] = String(line).trim().split(" ").map(Number);
  const alive = async () => {
    await new Promise(done => setTimeout(done, 200));
    assert.equal(child.exitCode, null, stderr);
    assert.equal(await (await fetch(`http://127.0.0.1:${http}/`)).text(), "alive", stderr);
  };
  await reset(http, "POST /upload HTTP/1.1\r\nHost: a\r\nContent-Length: 100\r\n\r\npartial", false);
  await alive();
  await reset(http, "GET /download HTTP/1.1\r\nHost: a\r\n\r\n", true);
  await alive();
  await reset(http, upgrade, true);
  await alive();
  await reset(tcp, "ping", true);
  await alive();
  await reset(tcp, "ping", false);
  await alive();
  assert.doesNotMatch(stderr, /Uncaught/);
});
