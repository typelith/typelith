// The Worker of recordings-main.ts.
import { parentPort } from "lith:worker";
import { record } from "@lapisui/audio/record";

const recorder = await record({ mimeType: "audio/ogg" });
await new Promise<void>(resolve => setTimeout(resolve, 900));
await recorder.stop();
parentPort!.postMessage("recorded");
