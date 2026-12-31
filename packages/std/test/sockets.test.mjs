import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { caseBinary } from "../../compiler/test/support/case-binary.mjs";

// lith:sockets and lith:dns against peers the program runs itself, so nothing leaves the machine.
const pem = readFileSync(new URL("../../../crates/lith-io/tests/fixtures/tls/localhost-initial.pem", import.meta.url), "utf8");
const at = pem.indexOf("-----BEGIN CERTIFICATE-----");
const identity = `const key = ${JSON.stringify(pem.slice(0, at))}, cert = ${JSON.stringify(pem.slice(at))};`;

// One line goes each way; the server prints what reached it.
const exchange = `
  async function exchange(server: Socket, client: Socket): Promise<void> {
    const out = client.writable.getWriter(), back = server.writable.getWriter();
    await out.write(new TextEncoder().encode("ping"));
    const request = server.readable.getReader();
    console.log(new TextDecoder().decode((await request.read()).value));
    await back.write(new TextEncoder().encode("pong"));
    const reply = client.readable.getReader();
    console.log(new TextDecoder().decode((await reply.read()).value));
    request.releaseLock(); reply.releaseLock(); out.releaseLock(); back.releaseLock();
    await client.close();
    await server.close();
  }
`;

const programs = caseBinary({
  tcp: `
    import { connect, listen, type Socket } from "lith:sockets";
    ${exchange}
    async function main(): Promise<void> {
      const listener = listen({ hostname: "127.0.0.1", port: 0 });
      const accepted = listener.accept();
      const client = connect({ hostname: "127.0.0.1", port: listener.port });
      await exchange(await accepted, client);
      await listener.close();
    }
    export function run(): void { main(); }
  `,
  tls: `
    import { connect, listen, type Socket } from "lith:sockets";
    ${identity}
    ${exchange}
    async function main(): Promise<void> {
      const listener = listen({ hostname: "127.0.0.1", port: 0 }, { tls: { cert, key } });
      const accepted = listener.accept();
      const client = connect({ hostname: "127.0.0.1", port: listener.port }, { secureTransport: "on", serverName: "localhost", ca: cert });
      await exchange(await accepted, client);
      await listener.close();
    }
    export function run(): void { main(); }
  `,
  // One client that speaks no TLS and one that says nothing: the next client still gets through.
  handshakes: `
    import { connect, listen, type Socket } from "lith:sockets";
    ${identity}
    ${exchange}
    async function main(): Promise<void> {
      const listener = listen({ hostname: "127.0.0.1", port: 0 }, { tls: { cert, key } });
      const plain = connect({ hostname: "127.0.0.1", port: listener.port });
      await plain.writable.getWriter().write(new TextEncoder().encode("GET / HTTP/1.1\\r\\n\\r\\n"));
      const silent = connect({ hostname: "127.0.0.1", port: listener.port });
      await silent.opened;
      const accepted = listener.accept();
      const client = connect({ hostname: "127.0.0.1", port: listener.port }, { secureTransport: "on", serverName: "localhost", ca: cert });
      await exchange(await accepted, client);
      await silent.close();
      await listener.close();
    }
    export function run(): void { main(); }
  `,
  // The peer ends its side. Unless the socket is half-open, the other side follows and `closed` resolves.
  halfopen: `
    import { connect, listen } from "lith:sockets";
    async function main(): Promise<void> {
      for (const allowHalfOpen of [false, true]) {
        const listener = listen({ hostname: "127.0.0.1", port: 0 }, { allowHalfOpen });
        const accepted = listener.accept();
        const client = connect({ hostname: "127.0.0.1", port: listener.port }, { allowHalfOpen: true });
        const server = await accepted;
        await client.writable.getWriter().close();
        const writer = server.writable.getWriter();
        const reader = server.readable.getReader();
        while (!(await reader.read()).done);
        if (allowHalfOpen) {
          await writer.write(new TextEncoder().encode("still open"));
          console.log(new TextDecoder().decode((await client.readable.getReader().read()).value));
          await server.close();
        }
        await server.closed;
        try { await writer.write(new Uint8Array(1)); console.log("written"); }
        catch { console.log("closed"); }
        await client.close();
        await listener.close();
      }
    }
    export function run(): void { main(); }
  `,
  unix: `
    import { connect, listen, type Socket } from "lith:sockets";
    import { mkdtempSync, rmSync } from "lith:fs";
    ${exchange}
    async function main(): Promise<void> {
      const dir = mkdtempSync("/tmp/lith-sockets-");
      const listener = listen({ path: dir + "/s" });
      const accepted = listener.accept();
      const client = connect({ path: dir + "/s" });
      await exchange(await accepted, client);
      await listener.close();
      rmSync(dir, { recursive: true, force: true });
    }
    export function run(): void { main(); }
  `,
  starttls: `
    import { connect, listen, type Socket } from "lith:sockets";
    ${identity}
    ${exchange}
    async function main(): Promise<void> {
      const listener = listen({ hostname: "127.0.0.1", port: 0 }, { tls: { cert, key } });
      const accepted = listener.accept();
      const plain = connect({ hostname: "127.0.0.1", port: listener.port }, { secureTransport: "starttls" });
      await plain.opened;
      const client = plain.startTls({ serverName: "localhost", ca: cert });
      await exchange(await accepted, client);
      await listener.close();
    }
    export function run(): void { main(); }
  `,
  // Two native streams piped into each other: native code moves the bytes, and the promise settles.
  copy: `
    import { connect, listen } from "lith:sockets";
    import { mkdtempSync, readFileSync, rmSync, writeStream } from "lith:fs";
    async function main(): Promise<void> {
      const dir = mkdtempSync("/tmp/lith-sockets-");
      const listener = listen({ hostname: "127.0.0.1", port: 0 });
      for (const preventClose of [false, true]) {
        const accepted = listener.accept();
        const client = connect({ hostname: "127.0.0.1", port: listener.port });
        const server = await accepted;
        const out = client.writable.getWriter();
        await out.write(new TextEncoder().encode("ping"));
        await out.close();
        const file = writeStream(dir + "/f");
        await server.readable.pipeTo(file, { preventClose });
        if (preventClose) {
          const more = file.getWriter();
          await more.write(new TextEncoder().encode(" more"));
          await more.close();
        }
        console.log(readFileSync(dir + "/f", "utf8"));
        await server.close();
      }
      await listener.close();
      rmSync(dir, { recursive: true, force: true });
    }
    export function run(): void { main(); }
  `,
  // A destination that fails under a pipe of two native streams.
  pipe: `
    import { connect, listen } from "lith:sockets";
    import { writeStream } from "lith:fs";
    async function main(): Promise<void> {
      const listener = listen({ hostname: "127.0.0.1", port: 0 });
      const accepted = listener.accept();
      const client = connect({ hostname: "127.0.0.1", port: listener.port });
      const server = await accepted;
      const out = client.writable.getWriter();
      await out.write(new TextEncoder().encode("ping"));
      await out.close();
      const full = writeStream("/dev/full");
      try { await server.readable.pipeTo(full); console.log("written"); }
      catch { console.log("refused"); }
      try { await full.getWriter().closed; console.log("closed"); }
      catch { console.log("errored"); }
      await server.close();
      await listener.close();
    }
    export function run(): void { main(); }
  `,
  dns: `
    import { resolve } from "lith:dns";
    import { connect, listen, UDPSocket, type Socket } from "lith:sockets";
    ${exchange}
    // Answers every A question with 127.0.0.1 and every other one with no records.
    async function answer(socket: UDPSocket): Promise<void> {
      const open = await socket.opened;
      const writer = open.writable.getWriter();
      for await (const query of open.readable) {
        const q = query.data;
        let end = 12;
        while (q[end] !== 0) end += q[end]! + 1;
        end += 5;
        const a = q[end - 3] === 1;
        const reply: number[] = [q[0]!, q[1]!, 0x81, 0x80, 0, 1, 0, a ? 1 : 0, 0, 0, 0, 0];
        for (let i = 12; i < end; i++) reply.push(q[i]!);
        if (a) reply.push(0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 127, 0, 0, 1);
        await writer.write({ data: new Uint8Array(reply), remoteAddress: query.remoteAddress, remotePort: query.remotePort });
      }
    }
    async function main(): Promise<void> {
      const socket = new UDPSocket({ localAddress: "127.0.0.1", localPort: 0 });
      const served = answer(socket);
      const servers = ["127.0.0.1:" + String((await socket.opened).localPort)];
      console.log((await resolve("made-up.test", { servers })).join(" "));
      const listener = listen({ hostname: "127.0.0.1", port: 0 });
      const accepted = listener.accept();
      const client = connect({ hostname: "made-up.test", port: listener.port }, { dns: { servers } });
      await exchange(await accepted, client);
      await listener.close();
      // A datagram sent by name is resolved by the servers of its socket.
      const sink = new UDPSocket({ localAddress: "127.0.0.1", localPort: 0 });
      const at = await sink.opened;
      const sender = new UDPSocket({ localAddress: "127.0.0.1", localPort: 0, dns: { servers } });
      const sending = (await sender.opened).writable.getWriter();
      await sending.write({ data: new TextEncoder().encode("datagram"), remoteAddress: "made-up.test", remotePort: at.localPort! });
      console.log(new TextDecoder().decode((await at.readable.getReader().read()).value!.data));
      await sender.close();
      await sink.close();
      await socket.close();
      await served;
    }
    export function run(): void { main(); }
  `,
});

for (const [name, what, expected] of [
  ["tcp", "connects over TCP to a listener of its own", ["ping", "pong"]],
  ["tls", "connects over TLS, trusting the given certificate", ["ping", "pong"]],
  ["dns", "resolves and connects through a DNS server of its own", ["127.0.0.1", "ping", "pong", "datagram"]],
  ["unix", "connects over a Unix socket", ["ping", "pong"]],
  ["halfopen", "closes its side after the peer, unless the socket is half-open", ["closed", "still open", "closed"]],
  ["handshakes", "accepts a client behind a broken and a silent one", ["ping", "pong"]],
  ["starttls", "starts TLS on an open connection", ["ping", "pong"]],
  ["pipe", "errors the destination of a pipe that it cannot write to", ["refused", "errored"]],
  ["copy", "pipes a socket into a file, closing it or not", ["ping", "ping more"]],
]) {
  test(what, () => assert.deepEqual(programs.run(name, { timeout: 30000 }).trimEnd().split("\n"), expected));
}
