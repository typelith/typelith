// The server wstest's fuzzingclient drives: echo every message. `sabotage` changes each echo by one byte.
import { serve, upgradeWebSocket } from "lith:http";
import * as process from "lith:process";

const sabotage = process.argv[2] === "sabotage";

async function main(): Promise<void> {
  await serve({ port: 9001 }, request => {
    const { socket, response } = upgradeWebSocket(request);
    socket.binaryType = "arraybuffer";
    socket.onmessage = event => {
      const data = event.data as string | ArrayBuffer;
      try {
      if (!sabotage) socket.send(data);
      else if (typeof data === "string") socket.send(data + "x");
      else socket.send(new Uint8Array(data.byteLength + 1));
      } catch (error) {
        console.log("send threw: " + (error instanceof Error ? error.name + ": " + error.message : String(error)));
      }
    };
    return response;
  });
  console.log("ready");
}
main();
