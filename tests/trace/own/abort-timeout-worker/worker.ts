import { parentPort, workerData } from "lith:worker";

const port = parentPort!;
if (workerData === "alone") {
  AbortSignal.timeout(3000).onabort = () => port.postMessage("never");
  port.postMessage("started");
} else {
  const s = AbortSignal.timeout(20);
  s.onabort = () => port.postMessage((s.reason as DOMException).name);
  setTimeout(() => port.postMessage("timer"), 300);
}
