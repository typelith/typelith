// @deviation: #40 — A status text of its own does not travel; the client's comes from the status code (Node sends and reads it on HTTP/1.1).
import { serve } from "lith:http";
const server = await serve({ port: 0 }, (request) => {
  const status = Number(new URL(request.url).searchParams.get("status"));
  return new Response("ok", { status, statusText: "Mine" });
});
for (const status of [200, 404, 299]) {
  const response = await fetch("http://127.0.0.1:" + server.port + "/?status=" + status);
  console.log(status, response.status, JSON.stringify(response.statusText), await response.text());
}
console.log(new Response("", { statusText: "Mine" }).statusText);
await server.close();
