import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { connect, openSocket } from "../../../tools/inspector/inspector-client.mjs";

export interface Endpoint { pid: number; host: string; port: number; controlToken?: string }

export async function inspector(endpoint: Endpoint, signal: AbortSignal) {
  assert.equal(endpoint.host, "127.0.0.1");
  const url = "ws://127.0.0.1:" + endpoint.port;
  if (!endpoint.controlToken) return connect(url + "/node", signal);

  // The worktree control socket wraps CDP requests in JSON-RPC 2.0.
  let id = 0;
  interface Reply { id: number; error?: { message: string }; result: unknown }
  const pending = new Map<number, (reply: Reply) => void>();
  const ws = await openSocket(url + "/rpc/" + endpoint.controlToken, signal,
    (reply: Reply) => pending.get(reply.id)?.(reply));
  ws.onclose = () => {
    for (const [id, done] of pending) done({ id, result: null, error: { message: "gateway disconnected" } });
  };
  return {
    async call(method: string, params: object = {}) {
      const ticket = ++id;
      const { promise, resolve } = Promise.withResolvers<Reply>();
      pending.set(ticket, resolve);
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(30000)]);
      const abort = () => resolve({ id: ticket, result: null, error: { message: "request timed out" } });
      timeout.addEventListener("abort", abort);
      try {
        assert.equal(ws.readyState, WebSocket.OPEN);
        ws.send(JSON.stringify({ jsonrpc: "2.0", id: ticket, method, params, isolate: 0 }));
        const reply = await promise;
        if (reply.error) throw Error(method + ": " + reply.error.message);
        return reply.result;
      } finally {
        timeout.removeEventListener("abort", abort);
        pending.delete(ticket);
      }
    },
    async close() { ws.close(); },
  };
}

export function injector(path: string) {
  const child = spawn(path, [], { stdio: ["pipe", "pipe", "inherit"] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let failure: Error | undefined;
  child.on("error", err => { failure = err; });
  child.stdin.on("error", err => { failure = err; });
  let busy = false;
  return {
    async send(op: string, params: object = {}) {
      assert(!busy, "concurrent OS injection");
      busy = true;
      const timer = setTimeout(() => child.kill("SIGKILL"), 30000);
      try {
        child.stdin.write(JSON.stringify({ op, ...params }) + "\n");
        const line = await lines.next();
        if (line.done) throw failure ?? Error("injector disconnected during " + op);
        const response = JSON.parse(line.value);
        assert.equal(response.ok, true, line.value);
        return response;
      } finally {
        clearTimeout(timer);
        busy = false;
      }
    },
    close() { child.stdin.end(); child.kill(); },
  };
}
