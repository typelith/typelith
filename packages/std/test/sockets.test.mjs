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
      await socket.close();
      await served;
    }
    export function run(): void { main(); }
  `,
});

for (const [name, what, expected] of [
  ["tcp", "connects over TCP to a listener of its own", ["ping", "pong"]],
  ["tls", "connects over TLS, trusting the given certificate", ["ping", "pong"]],
  ["dns", "resolves and connects through a DNS server of its own", ["127.0.0.1", "ping", "pong"]],
]) {
  test(what, () => assert.deepEqual(programs.run(name, { timeout: 30000 }).trimEnd().split("\n"), expected));
}
