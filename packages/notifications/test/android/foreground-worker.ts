// The Worker of foreground-main.tsx: a service of its own while the main program has one.
import { parentPort } from "lith:worker";
import { startForeground } from "@lapisui/notifications/foreground";

startForeground({ type: "dataSync", stopTitle: "Stop", notification: { id: "run", title: "of a Worker", body: "" } })
  .then(() => "started", (e: unknown) => (e as { code?: string }).code ?? String(e))
  .then(said => { parentPort!.postMessage(said); parentPort!.close(); });
