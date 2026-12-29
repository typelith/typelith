import { parentPort, workerData } from "lith:worker";
async function main(): Promise<void> {
  const response = await fetch("http://127.0.0.1:" + String(workerData) + "/");
  parentPort!.postMessage(await response.text());
}
void main();
