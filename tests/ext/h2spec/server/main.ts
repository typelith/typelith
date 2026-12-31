// The server h2spec talks to: h2c with prior knowledge. `main drop` closes every connection instead (the control run).
import { serve } from "lith:http";
import { listen } from "lith:sockets";
import * as process from "lith:process";

async function main(): Promise<void> {
  const drop = process.argv[2] === "drop";
  if (drop) {
    const listener = listen({ hostname: "127.0.0.1", port: 18443 });
    console.log("ready");
    for (;;) {
      const connection = await listener.accept();
      await connection.close();
    }
  }
  const server = serve({ host: "127.0.0.1", port: 18443 }, async request => {
    await request.arrayBuffer();
    return new Response("0123456789");
  });
  console.log("ready");
  await new Promise<void>(resolve => { void server; void resolve; });
}
main();
