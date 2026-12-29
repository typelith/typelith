import { connect, listenLocal, local as dial, serve, stdio, streams, type Connection } from "@typelith/http23";
import { open as open_, type FileHandle } from "lith:fs";
import * as process from "lith:process";
import { check, codeOf, conformance, equal, handler, sleep, until, within } from "../conformance.js";

const report = (name: string): void => console.log("ok " + name);
type Case = (args: string[]) => Promise<void>;

/** Asks for far more than fits into the windows and reads none of it. The test measures the server's memory. */
export async function slowReaders(connection: Connection, count: number, size: number): Promise<void> {
  const responses = await Promise.all(Array.from({ length: count }, () => connection.fetch("/large?size=" + size)));
  await sleep(1500);
  const reader = responses[0]!.body!.getReader();
  let got = 0;
  while (got < 2000000) got += (await reader.read()).value!.byteLength;
  equal(await (await connection.fetch("/hello?name=x")).text(), "hello x", "other requests go on");
  await connection.close({ force: true });
}

/** Opens `/ticks` exchanges until `count` are running. */
async function open(connection: Connection, count: number): Promise<ReadableStreamDefaultReader<Uint8Array>[]> {
  return Promise.all(Array.from({ length: count }, async () => {
    const reader = (await connection.fetch("/ticks")).body!.getReader();
    await reader.read();
    return reader;
  }));
}

export const local: Record<string, Case> = {
  async "stream-timeout"() {
    let cancelled = false;
    const readable = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } });
    const endpoint = streams({ readable, writable: new WritableStream<Uint8Array>() });
    const failed = codeOf(connect(endpoint, { connectTimeoutMs: 50 }));
    equal(await within(3000, "the handshake", failed), "ETIMEDOUT", "an idle peer");
    await until("the input pipe releases its source", () => cancelled && !readable.locked);
  },

  async "local-conformance"([path = ""]) {
    const listener = await listenLocal(path);
    equal(listener.address, path, "address");
    const server = serve(listener, handler);
    const connection = await connect(dial(path));
    await conformance(connection, report);
    await connection.close();
    equal([connection.state, (await connection.closed).code], ["closed", "E_CLOSED"], "after close");
    equal(await codeOf(connection.fetch("/hello")), "E_CLOSED", "a request after close");
    await server.close();
    equal(await codeOf(connect(dial(path))), "ENOENT", "the socket file is gone");
    console.log("done");
  },

  /** Serves until its standard input closes. */
  async "local-server"([path = ""]) {
    const server = serve(await listenLocal(path), handler);
    console.log("ready");
    process.onSignal("SIGTERM", () => { void server.close(); });
    await server.finished;
    console.log("stopped");
  },

  /** Another process at the other end: both sides must name it by what the kernel says. */
  async "local-peer"([path = "", uid = "", pid = ""]) {
    const accepted = async (c: Connection): Promise<bigint> => {
      const peer = await (await c.fetch("/peer")).json() as { kind: string; uid: number; pid: number; accepted: string };
      equal([peer.kind, peer.uid, peer.pid], ["unix", Number(uid), process.pid], "the client as the handler sees it");
      return BigInt(peer.accepted);
    };
    const before = process.hrtime();
    const connection = await connect(dial(path));
    const peer = connection.peer;
    if (peer.kind !== "unix") throw new Error("expected a Unix socket");
    equal([peer.uid, peer.pid], [Number(uid), Number(pid)], "the server as the client sees it");
    const first = await accepted(connection);
    check(first >= before, "accepted after dialing began");
    check(await accepted(connection) === first, "same accept time on one connection");
    await connection.close();
    const later = await connect(dial(path));
    check(await accepted(later) > first, "a later connection was accepted later");
    await later.close();
  },

  /** More connections, each in use, than the HTTP/1.1 server takes (16). */
  async "local-connections"([path = "", count = ""]) {
    const connections = await Promise.all(Array.from({ length: Number(count) }, () => connect(dial(path))));
    const readers = (await Promise.all(connections.map(c => open(c, 1)))).flat();
    for (const reader of readers) check(!(await reader.read()).done, "every connection's stream goes on");
    await Promise.all(connections.map(c => c.close({ force: true })));
    equal(connections.map(c => c.state).filter(s => s !== "closed").length, 0, "all closed");
  },

  "local-slow-readers": async ([path = "", count = "", size = ""]) => slowReaders(await connect(dial(path)), Number(count), Number(size)),

  async "local-closing"([path = ""]) {
    const server = serve(await listenLocal(path), handler);
    const connection = await connect(dial(path));
    const [reader] = await open(connection, 1);
    const up = new TransformStream<Uint8Array, Uint8Array>();
    const writer = up.writable.getWriter();
    const late = await connection.fetch("/late", { method: "POST", body: up.readable, duplex: "half" });

    // graceful: what runs goes on, new requests are refused, and that they were not processed is known
    const closed = server.close();
    await until("the client hears of it", () => connection.state === "closing");
    equal(await codeOf(connection.fetch("/hello")), "E_REFUSED", "a new request");
    await writer.write(new Uint8Array(7));
    await writer.close();
    equal(await late.text(), "got 7", "the exchange in progress");
    check(!(await reader!.read()).done, "the endless one goes on");
    equal(connection.state, "closing", "still closing");

    // forced: everything ends, as a close and not as a failure
    const failure = codeOf((async () => { for (;;) if ((await reader!.read()).done) return; })());
    await server.close({ force: true });
    await closed;
    equal(await failure, "E_CLOSED", "the endless one");
    equal([(await connection.closed).code, connection.state], ["E_CLOSED", "closed"], "the client's connection");
  },

  async "local-close-handlers"([path = ""]) {
    const stuck = Promise.withResolvers<void>();
    const server = serve(await listenLocal(path), () => {
      stuck.resolve();
      return new Promise<Response>(() => {});
    });
    const connection = await connect(dial(path));
    const failure = codeOf(connection.fetch("/never"));
    await stuck.promise;
    await within(3000, "forced close", server.close({ force: true }));
    check(await failure !== "no error", "the interrupted request failed");

    const started = Promise.withResolvers<void>();
    let answered = false;
    const next = serve(await listenLocal(path), async () => {
      started.resolve();
      await sleep(100);
      answered = true;
      return new Response("complete");
    });
    const client = await connect(dial(path));
    const body = client.fetch("/slow").then(response => response.text());
    await started.promise;
    await next.close();
    check(answered, "an orderly close waits for the handler");
    equal(await body, "complete", "the response");
  },

  /** The server is killed while an exchange runs. */
  async "local-crash"([path = "", pid = ""]) {
    const connection = await connect(dial(path));
    const [reader] = await open(connection, 1);
    const failure = codeOf((async () => { for (;;) if ((await reader!.read()).done) return; })());
    const hanging = codeOf(connection.fetch("/hang"));
    process.kill(Number(pid), "SIGKILL");
    equal(await within(5000, "the reader", failure), "E_CONNECTION", "the response");
    equal(await within(5000, "the request", hanging), "E_CONNECTION", "the request without a response");
    equal((await connection.closed).code, "E_CONNECTION", "the connection");
    // The dying process closes what it accepted before the listener: connect only when it is gone, reaped by the test
    await until("the server has exited", () => !process.alive(Number(pid)));
    equal(await codeOf(connect(dial(path))), "ECONNREFUSED", "a new connection");
    // the file the dead server left is no obstacle
    const next = serve(await listenLocal(path), handler);
    const again = await connect(dial(path));
    equal((await again.fetch("/hello")).status, 200, "the new server");
    await again.close();
    await next.close();
  },

  /** The server stops answering, but its socket stays open: only the keepalive can tell. */
  async "local-frozen"([path = "", pid = ""]) {
    const connection = await connect(dial(path), { keepAliveMs: 200, idleTimeoutMs: 1000 });
    const [reader] = await open(connection, 1);
    await sleep(1500);
    equal(connection.state, "open", "an answering server is kept");
    const failure = codeOf((async () => { for (;;) if ((await reader!.read()).done) return; })());
    process.kill(Number(pid), "SIGSTOP");
    try {
      equal(await within(4000, "the reader", failure), "ETIMEDOUT", "the response");
      equal((await connection.closed).code, "ETIMEDOUT", "the connection");
    } finally { process.kill(Number(pid), "SIGCONT"); }
  },

  async "local-taken"([path = ""]) {
    const server = serve(await listenLocal(path), handler);
    equal(await codeOf(listenLocal(path)), "EADDRINUSE", "a path in use");
    await server.close();
  },

  /** Has no file descriptor left while the first client comes. */
  async "local-starved"([path = ""]) {
    const server = serve(await listenLocal(path), handler);
    const release = new Promise<void>(done => { process.onSignal("SIGUSR1", () => done()); });
    process.onSignal("SIGTERM", () => { void server.close(); });
    const held: FileHandle[] = [];
    try { for (;;) held.push(await open_("/dev/null")); }
    catch (error) { equal((error as { code?: string }).code, "EMFILE", "the end of the descriptors"); }
    console.log("ready");
    await within(30000, "the parent saw the shortage", release);
    await Promise.all(held.map(file => file.close()));
    await server.finished;
    console.log("stopped");
  },

  // ---- stdio

  /** The server a parent starts. What it prints must not get between the frames. */
  async "stdio-server"() {
    const endpoint = await stdio();
    console.log("printed after stdio() was called");
    const server = serve(endpoint, (request, peer) => {
      console.log("a log line from the handler");
      return handler(request, peer);
    });
    await server.finished;
    console.error("server finished");
  },

  async "stdio-client"() {
    const child = process.spawn(process.execPath, ["stdio-server"], { stdio: ["pipe", "pipe", "inherit"] });
    const connection = await connect(streams({ readable: child.stdout!, writable: child.stdin! }, "child\nworker-2\n\n"));
    equal(connection.peer, { kind: "stream", label: "child\nworker-2\n\n" }, "the client's peer");
    equal(await (await connection.fetch("/peer")).json(), { kind: "stdio" }, "the server's peer");
    await conformance(connection, report);
    await connection.close();
    equal((await within(5000, "the child's exit", child.exited)).status, 0, "the child ends with its connection");
    console.log("done");
  },
};
