// One of several threads that need the shortcut of the program at the same time (notifications-main.ts).
import { parentPort } from "lith:worker";
import { ensureAumid } from "../../src/host/windows-aumid.js";

parentPort!.on("message", () => {
  let said = "registered";
  try { ensureAumid(); } catch (e) { said = e instanceof Error ? String(e.cause) : String(e); }
  parentPort!.postMessage(said);
  parentPort!.close();
});
parentPort!.postMessage("ready");
