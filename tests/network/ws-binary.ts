import { serve, upgradeWebSocket } from "lith:http";

async function main(): Promise<void> {
  const server = await serve({ port: 0 }, request => {
    const { socket, response } = upgradeWebSocket(request);
    socket.onmessage = event => socket.send(event.data);
    return response;
  });
  const client = new WebSocket("ws://127.0.0.1:" + server.port + "/echo");
  await new Promise<void>((resolve, reject) => {
    client.onopen = () => {
      client.send(new Blob([new Uint8Array([65])]));
      client.send("after");
    };
    client.onmessage = event => {
      if (event.data instanceof Blob) {
        console.log("blob", event.data.size);
        client.binaryType = "uint8array";
      } else if (typeof event.data === "string") {
        console.log(event.data);
        client.send(new Uint8Array([66]));
      } else if (event.data instanceof Uint8Array) {
        console.log("view", event.data[0]);
        client.binaryType = "arraybuffer";
        client.send(new Uint8Array([67]).buffer as ArrayBuffer);
      } else {
        console.log("buffer", new Uint8Array(event.data)[0]);
        client.close(1000, "done");
      }
    };
    client.onerror = () => reject(new Error("WebSocket failed"));
    client.onclose = event => { console.log(event.code, event.wasClean); resolve(); };
  });
  await server.close();
}
main();
