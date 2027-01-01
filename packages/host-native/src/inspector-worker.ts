import { parentPort, workerData } from "lith:worker";
import { parseEndpoint, tcpEndpoint } from "../../compiler/src/driver/inspector/endpoint.ts";
import { serve, upgradeWebSocket } from "lith:http";
import { listen, type Socket } from "lith:sockets";
import type { Delivery, Notice } from "./inspector.ts";

import { randomBytes, sha256, timingSafeEqual } from "lith:crypto";
import { DevWire, devKey } from "../../compiler/src/driver/hot-reload/dev-wire.ts";

const send = (msg: Notice): void => parentPort!.postMessage(msg);
const peers = new Map<number, (msg: Delivery) => void>();
let sequence = 0;
parentPort!.on("message", data => {
  const msg = data as Delivery;
  peers.get(msg.id)?.(msg);
});

async function start(): Promise<void> {
  const { port, endpoint } = workerData as { port: number; endpoint: string };
  const address = parseEndpoint(endpoint);
  const listener = listen({ hostname: address.host, port: address.port });
  const crypto = { randomBytes, timingSafeEqual, hmac: (key: Uint8Array, data: Uint8Array) => sha256.hmac(key, data) };
  const key = devKey(crypto);
  const controlToken = devKey(crypto);

  const receive = async (socket: Socket): Promise<void> => {
    const id = ++sequence;
    const reader = socket.readable.getReader(), writer = socket.writable.getWriter();
    // `close` of a socket ends no read that waits
    const close = (): void => { peers.delete(id); void reader.cancel().catch(() => {}); void socket.close(); };
    let writes = Promise.resolve();
    const write = (bytes: Uint8Array): void => {
      writes = writes.then(() => writer.write(bytes)).catch(close);
    };
    const wire = new DevWire(key, crypto, write, packet => send({ id, packet }), close);
    const deadline = setTimeout(() => { if (!wire.authenticated) close(); }, 5000);
    send({ id, open: true });
    peers.set(id, ({ packet }) => {
      if (packet) {
        try { wire.send(packet); } catch { if (wire.stopped) close(); }
      } else {
        wire.close();
        void writes.then(close);
      }
    });
    try {
      while (peers.has(id)) {
        const { done, value } = await reader.read();
        if (done) break;
        wire.receive(value);
      }
    } finally {
      clearTimeout(deadline);
      send({ id });
      close();
    }
  };
  const accept = async (): Promise<void> => {
    for (;;) {
      void receive(await listener.accept()).catch(() => {});
    }
  };
  const server = await serve({ host: "127.0.0.1", port, maxBody: 1048576 }, async request => {
    const id = ++sequence;
    const path = new URL(request.url).pathname;
    const result = await new Promise<Delivery>(resolve => {
      peers.set(id, resolve);
      send({ id, path, host: request.headers.get("host"), origin: request.headers.get("origin") });
    });
    peers.delete(id);
    if (result.status !== 101) {
      return new Response(result.text ?? "", { status: result.status!, headers: { "Content-Type": "application/json" } });
    }
    const { socket, response } = upgradeWebSocket(request);
    // It takes no text before it is open, so the gateway, which may answer at once, hears of it only then
    socket.onopen = () => {
      peers.set(id, ({ text }) => { if (text === undefined) socket.close(); else socket.send(text); });
      send({ id, open: true, text: path });
    };
    socket.onmessage = event => send({ id, text: String(event.data) });
    socket.onclose = () => { peers.delete(id); send({ id }); };
    return response;
  });
  send({ id: 0, server: { endpoint: tcpEndpoint(listener.port, address.host), key, controlToken, port: server.port } });
  await accept();
}

void start().catch(e => send({ id: 0, error: String(e) }));
