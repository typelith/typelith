// The Worker of wake-main.ts.
import { parentPort } from "lith:worker";
import { keepAwake } from "@lapisui/device/power";

parentPort!.on("message", () => {});
await keepAwake();
parentPort!.postMessage("held");
