// `Server` over a server that fails, and `fetch` over an exchange that does: src as it is, with the native half played by the test.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { registerHooks } from "node:module";

registerHooks({
  resolve(name, context, next) {
    if (name.startsWith("lith:")) return { url: "data:text/javascript,", shortCircuit: true };
    return next(context.parentURL?.includes("/http23/src/") ? name.replace(/\.js$/, ".ts") : name, context);
  },
});
const { NativeServer } = await import("../src/server.ts");
const { NativeConnection } = await import("../src/client.ts");

const REASON = "listen on /run/a.sock: Bad file descriptor (os error 9)";
/** Accepts nothing; ends when it is closed, or fails at once. */
function native(fails) {
  let end;
  const closed = new Promise(done => { end = done; });
  return { drain: () => end(), abort: () => end(), requests: () => new ReadableStream({ async start(c) { if (fails) throw new Error(REASON); await closed; c.close(); } }) };
}

if (process.argv[2] === "unheard") {
  new NativeServer(native(true), () => new Response());
  setTimeout(() => console.log("went on"), 100);
} else {
  test("a failure of the listener comes from `finished`, not again from `close`", async () => {
    const server = new NativeServer(native(true), () => new Response());
    await assert.rejects(server.finished, { message: REASON });
    await server.close();
    await server.close({ force: true });
  });

  test("a status a Response cannot carry fails the fetch and cancels the exchange", async () => {
    const cancelled = [];
    const call = { head: async () => ({ status: 600, headers: "" }), cancel: reason => cancelled.push(reason), body: () => assert.fail("the body was taken") };
    const connection = new NativeConnection({ peer: () => "stdio", request: () => call });
    await assert.rejects(connection.fetch("https://test/"), { name: "TypeError", message: "fetch: the server answered with status 600" });
    assert.equal(cancelled.length, 1);
  });

  test("a thrown value that cannot be printed still gets a 500", async t => {
    const log = t.mock.method(console, "error", () => {});
    const closed = Promise.withResolvers();
    const replies = [];
    const exchange = {
      closed: () => closed.promise, method: () => "GET", url: () => "https://test/", headers: () => "", bytes: () => new Uint8Array(), peer: () => "stdio",
      respond(status) { replies.push(status); closed.resolve(); },
    };
    const server = new NativeServer({ requests: () => [exchange] }, () => {
      throw { toString() { throw new Error("format"); } };
    });
    await server.finished;
    assert.deepEqual(replies, [500]);
    assert.match(log.mock.calls[0].arguments[0], /the handler failed: could not format/);
  });

  test("a server that was closed has finished", async () => {
    const server = new NativeServer(native(false), () => new Response());
    await server.close();
    await server.finished;
  });

  test("a failure nobody takes ends the program and says why, as an 'error' without a listener does in Node", () => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [import.meta.filename, "unheard"], { encoding: "utf8" });
    assert.deepEqual([status, stdout], [1, ""]);
    assert.ok(stderr.includes(REASON), stderr);
  });

  test("a failure that comes after `close` was called is still told", async () => {
    let fail;
    const failed = new Promise((_, no) => { fail = no; });
    const server = new NativeServer({ drain() {}, abort() {}, requests: () => new ReadableStream({ start: () => failed }) }, () => new Response());
    const closed = server.close();
    fail(new Error(REASON));
    await closed;
    await assert.rejects(server.finished, { message: REASON });
  });
}
