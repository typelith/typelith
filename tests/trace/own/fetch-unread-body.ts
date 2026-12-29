// A response body nobody reads does not keep the program alive: Node exits with code 0 once the awaited work is done.
// The body's host op waits for guest credit forever; the run must finish promptly with exit 0.
import { serve } from "lith:http";

async function main(): Promise<void> {
  const server = await serve({ port: 0 }, async (): Promise<Response> => new Response("never read"));
  const base = "http://127.0.0.1:" + server.port;
  const unread = await fetch(base + "/a");
  console.log(unread.status, unread.bodyUsed, unread.headers.get("content-type"));
  const also = await fetch(base + "/b");
  console.log(also.status, also.body !== null);
  await server.close();
  await server.finished;
  console.log("done");
}
main();
