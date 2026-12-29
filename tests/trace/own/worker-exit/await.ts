import { parentPort } from "lith:worker";

export const prefix = await new Promise<string>((resolve) => {
  setTimeout(() => resolve("received "), 10);
});
const port = parentPort!;
port.on("message", (message: unknown) => {
  port.postMessage(prefix + String(message));
  port.close();
});
