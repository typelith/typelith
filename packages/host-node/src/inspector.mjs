import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { DevWire, devKey } from "../../compiler/src/driver/hot-reload/dev-wire.ts";
import { parseEndpoint, tcpEndpoint } from "../../compiler/src/driver/inspector/endpoint.ts";
import { once } from "node:events";
import { createServer } from "node:http";
import { createServer as netServer } from "node:net";
import { WebSocketServer } from "ws";

const host = "127.0.0.1";

export async function listenInspector(port, endpoint, gateway) {
  const crypto = { randomBytes, timingSafeEqual, hmac: (key, data) => createHmac("sha256", key).update(data).digest() };
  const key = devKey(crypto);
  const controlToken = devKey(crypto);
  const streams = new Set();
  const transport = netServer(socket => {
    socket.setNoDelay(true);
    streams.add(socket);
    const wire = new DevWire(key, crypto, bytes => socket.write(bytes), packet => child.message(packet), () => socket.end());
    const deadline = setTimeout(() => { if (!wire.authenticated) socket.destroy(); }, 5000);
    const child = gateway.child({
      send: packet => { try { wire.send(packet); } catch (e) { if (wire.stopped) socket.destroy(); throw e; } },
      close: () => {
        if (!socket.destroyed) {
          wire.close();
          socket.end();
        }
      },
    });
    socket.on("data", bytes => { try { wire.receive(bytes); } catch { socket.destroy(); } });
    socket.on("error", () => socket.destroy());
    socket.on("close", () => { clearTimeout(deadline); streams.delete(socket); child.closed(); });
  });
  const address = parseEndpoint(endpoint);
  transport.listen(address.port, address.host);
  await once(transport, "listening");
  endpoint = tcpEndpoint(transport.address().port, address.host);

  const ws = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });
  const allowed = req => gateway.allowed(req.headers.host, req.headers.origin);
  const server = createServer((req, res) => {
    const body = allowed(req) ? gateway.discovery(req.url.split("?")[0]) : undefined;
    res.writeHead(body === undefined ? 404 : 200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(body);
  });
  server.on("upgrade", (req, socket, head) => {
    const path = req.url.split("?")[0];
    if (!allowed(req) || !gateway.accepts(path)) return socket.destroy();
    ws.handleUpgrade(req, socket, head, peer => {
      const client = gateway.client(path, { send: text => peer.send(text), close: () => peer.terminate() });
      peer.on("message", data => client.message(data.toString()));
      peer.on("error", () => peer.terminate());
      peer.on("close", () => client.closed());
    });
  });
  try {
    server.listen(port, host);
    await once(server, "listening");
  } catch (error) {
    transport.close();
    throw error;
  }
  return {
    port: server.address().port, endpoint, key, controlToken, pid: process.pid,
    async close() {
      for (const stream of streams) stream.destroy();
      ws.close();
      await Promise.all([server, transport].map(s => new Promise(resolve => s.close(resolve))));
    },
  };
}
