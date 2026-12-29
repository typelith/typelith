// The Worker of auth-owner-main.ts: one sign-in, whose state is its workerData. It ends with it, unless it is terminated before.
import { parentPort, workerData } from "lith:worker";
import { openAuthSession } from "@lapisui/browser";

parentPort!.on("message", () => {}); // stay
void openAuthSession({ state: String(workerData), redirect: { kind: "fixed", uri: "lithauth://callback" }, authorizationUrl: () => "https://example.com/worker" })
  .then(r => JSON.stringify(r), (e: unknown) => String(e))
  .then(said => { parentPort!.postMessage(said); parentPort!.close(); });
parentPort!.postMessage("waiting");
