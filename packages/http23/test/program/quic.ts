import { connect, generateIdentity, listenQuic, quic, serve } from "@typelith/http23";
import * as process from "lith:process";
import { codeOf, conformance, equal, handler, sleep, within } from "../conformance.js";
import { slowReaders } from "./local.js";

export const udp: Record<string, (args: string[]) => Promise<void>> = {
  async "quic-conformance"() {
    const identity = generateIdentity();
    const listener = await listenQuic({ identity, clients: "any" });
    equal(listener.address, "127.0.0.1", "address");
    const server = serve(listener, handler);
    const to = { host: "127.0.0.1", port: listener.port };

    // first use: take the key, pin it from then on
    const first = await connect(quic({ ...to, fingerprint: null }));
    equal([first.protocol, first.fingerprint, first.peer], ["h3", identity.fingerprint, { kind: "udp", address: "127.0.0.1", port: listener.port, fingerprint: identity.fingerprint }], "the first connection");
    const peer = await (await first.fetch("/peer")).json() as { kind: string; address: string; port: number; fingerprint: string | null };
    equal([peer.kind, peer.address, peer.port !== 0, peer.fingerprint], ["udp", "127.0.0.1", true, null], "the client as the handler sees it");
    await first.close();
    equal(await codeOf(connect(quic({ ...to, fingerprint: generateIdentity().fingerprint }))), "E_FINGERPRINT", "another key");
    equal(await codeOf(connect(quic({ ...to, fingerprint: "sha256:12" }))), "EINVAL", "not a fingerprint");

    const connection = await connect(quic({ ...to, fingerprint: first.fingerprint }));
    await conformance(connection, name => console.log("ok " + name));

    // a new local socket under a running exchange
    const before = await (await connection.fetch("/peer")).json() as { port: number };
    const ticks = (await connection.fetch("/ticks?rebind")).body!.getReader();
    await ticks.read();
    await connection.rebind();
    for (let i = 0; i < 20; i++) equal((await ticks.read()).done, false, "the stream goes on");
    const after = await (await connection.fetch("/peer")).json() as { port: number };
    equal(before.port === after.port, false, "the server sees the new port");
    await ticks.cancel();

    await connection.close();
    equal([connection.state, (await connection.closed).code], ["closed", "E_CLOSED"], "after close");
    await server.close();

    // only known clients
    const [known, stranger] = [generateIdentity(), generateIdentity()];
    const closed = await listenQuic({ identity, clients: [known.fingerprint] });
    const strict = serve(closed, handler);
    const door = { host: "127.0.0.1", port: closed.port, fingerprint: identity.fingerprint };
    equal(await codeOf(connect(quic(door))), "E_ADMISSION", "a client without a key");
    equal(await codeOf(connect(quic({ ...door, identity: stranger }))), "E_ADMISSION", "an unknown client");
    const guest = await connect(quic({ ...door, identity: known }));
    equal((await (await guest.fetch("/peer")).json() as { fingerprint: string }).fingerprint, known.fingerprint, "the handler knows the client");
    await guest.close();
    await strict.close();
    console.log("done");
  },

  /** The list of clients changes under running exchanges: who is taken off is out at once, the others go on. */
  async "quic-admit"() {
    const [identity, kept, taken, added] = [generateIdentity(), generateIdentity(), generateIdentity(), generateIdentity()];
    const listener = await listenQuic({ identity, clients: [kept.fingerprint, taken.fingerprint] });
    const server = serve(listener, handler);
    const door = { host: "127.0.0.1", port: listener.port, fingerprint: identity.fingerprint };
    const [a, b] = [await connect(quic({ ...door, identity: kept })), await connect(quic({ ...door, identity: taken }))];
    equal(await codeOf(connect(quic({ ...door, identity: added }))), "E_ADMISSION", "not in the list yet");
    const [ticks, cut] = [(await a.fetch("/ticks")).body!.getReader(), (await b.fetch("/ticks")).body!.getReader()];
    await ticks.read();
    await cut.read();

    listener.admit([kept.fingerprint, added.fingerprint]);
    const failure = codeOf((async () => { for (;;) if ((await cut.read()).done) return; })());
    equal(await within(1000, "the stream of the client taken off", failure), "E_CLOSED", "its stream");
    equal((await b.closed).code, "E_CLOSED", "its connection");
    equal(await codeOf(connect(quic({ ...door, identity: taken }))), "E_ADMISSION", "and it does not come back");
    for (let i = 0; i < 20; i++) equal((await ticks.read()).done, false, "the other stream goes on");
    equal([a.state, (await a.fetch("/hello")).status], ["open", 200], "on the same connection");
    const c = await connect(quic({ ...door, identity: added }));
    equal((await c.fetch("/hello")).status, 200, "the client added");

    listener.admit("any");
    const guest = await connect(quic(door));
    equal((await guest.fetch("/hello")).status, 200, "a client without a key");
    listener.disconnect(added.fingerprint);
    equal((await within(1000, "the client disconnected", c.closed)).code, "E_CLOSED", "by name, though anyone may come");
    const again = await connect(quic({ ...door, identity: added }));
    equal([(await again.fetch("/hello")).status, (await guest.fetch("/hello")).status], [200, 200], "it may come back; the guest stayed");
    listener.admit([kept.fingerprint]);
    equal((await within(1000, "the guest", guest.closed)).code, "E_CLOSED", "out again");
    for (const invalid of ["sha256:12", "", kept.fingerprint + "\n" + taken.fingerprint, kept.fingerprint + "\r\n"]) {
      let refused = "";
      try { listener.admit([invalid]); } catch (e) { refused = (e as { code?: string }).code ?? ""; }
      equal(refused, "EINVAL", "not a fingerprint");
    }
    equal((await a.fetch("/hello")).status, 200, "a list that is refused changes nothing");
    equal(await codeOf(connect(quic({ ...door, identity: taken }))), "E_ADMISSION", "the rule still excludes other clients");
    await ticks.cancel();
    await a.close();
    await server.close();
    console.log("done");
  },

  /** Whoever waited for `close` can listen on the same port, whatever the connections were doing. */
  async "quic-relisten"() {
    const identity = generateIdentity();
    let port = 0;
    for (let round = 0; round < 20; round++) {
      const listener = await listenQuic({ identity, clients: "any", port });
      port = listener.port;
      const server = serve(listener, handler);
      const connection = await connect(quic({ host: "127.0.0.1", port, fingerprint: identity.fingerprint }));
      const reader = (await connection.fetch("/ticks")).body!.getReader();
      await reader.read();
      const failure = codeOf((async () => { for (;;) if ((await reader.read()).done) return; })());
      if (round % 2 === 0) await reader.cancel();
      await within(3000, "the close", server.close({ force: round % 2 === 1 }));
      await failure;
    }
    console.log("done");
  },

  async "quic-server"() {
    const listener = await listenQuic({ identity: generateIdentity(), clients: "any" });
    const server = serve(listener, handler);
    console.log("ready " + listener.port);
    process.onSignal("SIGTERM", () => { void server.close(); });
    await server.finished;
  },

  /** 300 requests at once, more than a server takes by default: the rest wait, and none fails. */
  async "quic-queue"() {
    let running = 0, most = 0;
    const listener = await listenQuic({ identity: generateIdentity(), clients: "any" });
    const server = serve(listener, async request => {
      most = Math.max(most, ++running);
      // Long enough for all that may come to be here.
      await sleep(500);
      running--;
      return new Response(await request.text());
    });
    const connection = await connect(quic({ host: "127.0.0.1", port: listener.port, fingerprint: null }));
    const answers = await within(60000, "300 requests", Promise.all(Array.from({ length: 300 }, async (_, i) =>
      (await connection.fetch("/", { method: "POST", body: String(i) })).text())));
    equal(answers, Array.from({ length: 300 }, (_, i) => String(i)), "answers");
    equal(most, 128, "requests in progress");
    await connection.close();
    await server.close();
  },

  "quic-slow-readers": async ([port = "", count = "", size = ""]) =>
    slowReaders(await connect(quic({ host: "127.0.0.1", port: Number(port), fingerprint: null })), Number(count), Number(size)),

  /** A killed server says nothing: the idle timeout finds out, and a new connection reaches its successor on the same port. */
  async "quic-crash"([port = "", pid = ""]) {
    const to = { host: "127.0.0.1", port: Number(port) };
    const connection = await connect(quic({ ...to, fingerprint: null }), { keepAliveMs: 200, idleTimeoutMs: 1000 });
    const reader = (await connection.fetch("/ticks")).body!.getReader();
    await reader.read();
    const failure = codeOf((async () => { for (;;) if ((await reader.read()).done) return; })());
    const start = performance.now();
    process.kill(Number(pid), "SIGKILL");
    equal(await within(4000, "the reader", failure), "ETIMEDOUT", "the response");
    equal((await connection.closed).code, "ETIMEDOUT", "the connection");
    console.log("noticed after " + (performance.now() - start).toFixed(0) + " ms");
    const next = serve(await listenQuic({ identity: generateIdentity(), clients: "any", port: Number(port) }), handler);
    equal(await codeOf(connect(quic({ ...to, fingerprint: connection.fingerprint }))), "E_FINGERPRINT", "the successor has another key");
    const again = await connect(quic({ ...to, fingerprint: null }));
    equal((await again.fetch("/hello")).status, 200, "the successor");
    await again.close();
    await next.close();
  },
};
