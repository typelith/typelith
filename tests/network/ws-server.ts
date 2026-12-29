import { serve, upgradeWebSocket } from "lith:http";

async function main(): Promise<void> {
  let finish = (): void => {};
  const finished = new Promise<void>(resolve => { finish = resolve; });
  const server = await serve({ port: 0 }, async request => {
    const { socket, response } = upgradeWebSocket(request, { protocol: "chat" });
    await Promise.resolve();
    if (request.url.endsWith("/throw")) throw new Error("handler failed");
    if (request.url.endsWith("/reject")) return new Response("rejected", { status: 403 });
    socket.onmessage = event => {
      socket.send(event.data);
    };
    socket.onclose = event => {
      socket.send("€");
      console.log("closed", event.code, event.reason, event.wasClean, socket.bufferedAmount);
      if (request.url.endsWith("/half")) finish();
    };
    return response;
  });
  console.log("port", server.port);
  await finished;
  await server.close();
}
main();
