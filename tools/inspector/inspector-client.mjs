import assert from "node:assert/strict";
import { checkEvent, checkResult } from "./cdp-schema.mjs";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

export async function until(signal, read) {
  for (;;) {
    const result = await read();
    if (result) return result;
    await delay(10, undefined, { signal });
  }
}

export async function openSocket(url, signal, receive) {
  const ws = new WebSocket(url);
  ws.onmessage = e => receive(JSON.parse(e.data));
  await once(ws, "open", { signal });
  return ws;
}

/** Every reply and event is checked against the protocol. */
export async function connect(url, signal) {
  const queue = [];
  const ws = await openSocket(url, signal, msg => {
    if (msg.method) checkEvent(msg);
    queue.push(msg);
  });
  const take = predicate => until(signal, () => {
    const i = queue.findIndex(predicate);
    if (i >= 0) return queue.splice(i, 1)[0];
    assert.equal(ws.readyState, WebSocket.OPEN, "CDP disconnected");
  });
  let seq = 0;
  return {
    async call(method, params = {}) {
      const id = ++seq;
      ws.send(JSON.stringify({ id, method, params }));
      const response = await take(m => m.id === id);
      assert.equal(response.error, undefined, method + " " + JSON.stringify(response.error));
      checkResult(method, response.result);
      return response.result;
    },
    async event(method) { return (await take(m => m.method === method)).params; },
    async close() {
      if (ws.readyState === WebSocket.CLOSED) return;
      const done = once(ws, "close", { signal });
      ws.close();
      await done;
    },
  };
}

