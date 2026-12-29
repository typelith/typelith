// A loopback peer for both runs. Wait for the entire 64 KiB send before
// replying, so bufferedAmount is observed only after a network round trip.
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { once } from "node:events";

export async function peer() {
  const server = createServer((req, res) => {
    if (req.url !== "/events") return res.writeHead(404).end();
    if (req.headers["last-event-id"] === "hello") return res.writeHead(204).end();
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write("retry: 00025\nid: hello\ndata:test\r");
    setTimeout(() => res.end("\ndata\ndata:test\r\n\r\n"), 10);
  });
  const sockets = new Set();
  server.on("upgrade", (request, socket, head) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    const accept = createHash("sha1").update(request.headers["sec-websocket-key"] +
      "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n" +
      "Sec-WebSocket-Accept: " + accept + "\r\n\r\n");
    let pending = head;
    let size = 0;
    socket.on("data", chunk => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 2) {
        const op = pending[0] & 15;
        const n = pending[1] & 127;
        const offset = n === 127 ? 10 : n === 126 ? 4 : 2;
        if (pending.length < offset + 4) return;
        const length = n === 127 ? Number(pending.readBigUInt64BE(2)) : n === 126 ? pending.readUInt16BE(2) : n;
        if (pending.length < offset + 4 + length) return;
        const mask = pending.subarray(offset, offset + 4);
        const body = pending.subarray(offset + 4, offset + 4 + length);
        pending = pending.subarray(offset + 4 + length);
        for (let i = 0; i < length; i++) body[i] ^= mask[i % 4];
        if (op === 8) return socket.end(Buffer.concat([Buffer.from([0x88, length]), body]));
        if ((op !== 1 && op !== 0) || !body.equals(Buffer.alloc(length, 120))) return socket.destroy();
        size += length;
        if (size === 65536) socket.write(Buffer.from([1, 2, 80, 65, 128, 2, 83, 83]));
      }
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { port: server.address().port, close() {
    for (const socket of sockets) socket.destroy();
    server.close();
  }};
}
