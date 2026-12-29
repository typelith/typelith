import { pid } from "lith:process";
import { Worker } from "lith:worker";
import type { Handler, InspectorGateway, InspectorServer, ListenInspector } from "../../compiler/src/driver/inspector/gateway.ts";

// Keep socket, CBOR and WebSocket allocations off the compiler heap. A quiet
// interval between CDP requests must not repeatedly collect the whole project.
export interface Notice {
  id: number;
  server?: Omit<InspectorServer, "close" | "pid">;
  error?: string;
  path?: string;
  host?: string | null;
  origin?: string | null;
  open?: boolean;
  packet?: Record<string, unknown>;
  text?: string;
}

export interface Delivery {
  id: number;
  packet?: object;
  text?: string;
  status?: number;
}

export const listenInspector: ListenInspector = (port, endpoint, gateway) => new Promise((resolve, reject) => {
  const worker = new Worker(new URL("./inspector-worker.ts", import.meta.url), { workerData: { port, endpoint } });
  const targets = new Map<number, ReturnType<InspectorGateway["child"]>>();
  const clients = new Map<number, Handler>();
  const send = (msg: Delivery): void => worker.postMessage(msg);
  let closing = false;
  worker.on("message", data => {
    if (closing) return;
    const { id, server, error, path, host, origin, open, packet, text } = data as Notice;
    const close = (): void => send({ id });
    if (server) {
      resolve({ ...server, pid, async close() { closing = true; await worker.terminate(); } });
    } else if (error) {
      reject(new Error(error));
      void worker.terminate();
    } else if (path !== undefined) {
      if (!gateway.allowed(host, origin)) send({ id, status: 403 });
      else if (gateway.accepts(path)) send({ id, status: 101 });
      else {
        const body = gateway.discovery(path);
        send(body === undefined ? { id, status: 404 } : { id, status: 200, text: body });
      }
    } else if (open) {
      if (text !== undefined) clients.set(id, gateway.client(text, { send: value => send({ id, text: value }), close }));
      else targets.set(id, gateway.child({ send: value => send({ id, packet: value }), close }));
    } else if (packet) {
      try { targets.get(id)?.message(packet); } catch { close(); }
    } else if (text !== undefined) clients.get(id)?.message(text);
    else {
      targets.get(id)?.closed();
      targets.delete(id);
      clients.get(id)?.closed();
      clients.delete(id);
    }
  });
  worker.on("error", reason => reject(reason));
  worker.on("exit", () => {
    for (const target of targets.values()) target.closed();
    for (const client of clients.values()) client.closed();
    if (!closing) reject(new Error("Inspector transport worker exited"));
  });
});
