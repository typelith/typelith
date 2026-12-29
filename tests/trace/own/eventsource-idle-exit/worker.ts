import { parentPort, workerData } from "lith:worker";

const port = parentPort!;
const es = new EventSource(workerData as string);
es.onmessage = (e: MessageEvent): void => port.postMessage("message " + String(e.data));
es.onerror = (): void => port.postMessage("error, connecting " + String(es.readyState === EventSource.CONNECTING));
