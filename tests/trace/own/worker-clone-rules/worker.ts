import { parentPort, workerData } from "lith:worker";
import { describeValue, uncloneable } from "./values.js";

const port = parentPort!;
port.postMessage(describeValue(workerData));
port.on("message", (m: unknown) => {
  if (m === "stop") {
    port.close();
    return;
  }
  if (m === "refuse") {
    const names: string[] = [];
    for (const [name, make] of uncloneable()) {
      try {
        port.postMessage(make());
        names.push(name + " was sent");
      } catch (e) {
        names.push((e as Error).name);
      }
    }
    port.postMessage(names.join());
    return;
  }
  port.postMessage(m === null || typeof m !== "object" || Object.hasOwn(m, "self") ? "" : describeValue(m));
  port.postMessage(m);
});
