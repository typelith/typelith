// The server h2spec talks to: h2c with prior knowledge. `main drop` closes every connection instead (the control run).
import { serve, streams } from "@typelith/http23";
import { listenTcp } from "lith:net";
import * as process from "lith:process";

async function main(): Promise<void> {
  const drop = process.argv[2] === "drop";
  const listener = await listenTcp({ host: "127.0.0.1", port: 18443 });
  console.log("ready");
  for (;;) {
    const connection = await listener.accept();
    if (drop) {
      await connection.close();
      continue;
    }
    const server = serve(streams({ readable: connection.readable, writable: connection.writable }), async request => {
      await request.arrayBuffer();
      return new Response("0123456789");
    });
    server.finished.catch((error: unknown) => { console.log("connection: " + (error instanceof Error ? error.message : String(error))); });
  }
}
main();
