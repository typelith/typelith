// A Worker that waits for an answer from the network does not end before it has it.
import { serve } from "lith:http";
import { Worker } from "lith:worker";

const server = await serve({ port: 0 }, async (): Promise<Response> => {
  await new Promise<void>((resolve: () => void): void => { setTimeout(resolve, 100); });
  return new Response("late");
});
await new Promise<void>((resolve: () => void): void => {
  const w = new Worker(new URL("./network.ts", import.meta.url), { workerData: server.port });
  w.on("message", (m: unknown) => { console.log("message " + String(m)); });
  w.on("error", (_e: unknown) => { console.log("error"); });
  w.on("exit", (code: unknown) => { console.log("exit " + String(code)); resolve(); });
});
await server.close();
console.log("done");
