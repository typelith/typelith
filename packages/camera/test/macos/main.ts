// Run as a bare executable. There is no usage string, so open must return before requesting access.
import { permission, open, PlatformError } from "@lapisui/camera";
import { MacCamera } from "lith:native:camera";
import { $readVoid } from "@typelith/bindgen-runtime";
import { MacSession, result } from "../../src/host/macos-session.js";
import { scan } from "@lapisui/camera/scanner";
import { show } from "@lapisui/camera/preview";
import type { Element } from "@lapisui/core";

async function refusal(run: () => unknown): Promise<void> {
  try { await run(); }
  catch (e) { if (e instanceof PlatformError) { console.log(e.code); return; } throw e; }
  throw new Error("unexpected success");
}

if (MacCamera.declared()) throw new Error("this program requires an empty Info.plist");
console.log(await permission.get());
await refusal(() => open());
// The unstarted producer has no inputs. It must still answer every request and drain on close.
const camera = new MacCamera();
const session = new MacSession(camera);
const ticket = camera.preview();
if (ticket <= 0 || camera.failed()) throw new Error("invalid preview reservation");
camera.detach(ticket);
camera.detach(ticket);
await refusal(() => session.capture());
await refusal(() => scan(session, { formats: ["qr_code"] })[Symbol.asyncIterator]().next());
await refusal(() => result(MacCamera.read(camera, ["org.iso.QRCode"]), $readVoid));
camera.stop();
await session.close();
await session[Symbol.asyncDispose]();
await refusal(() => session.capture());
await refusal(() => scan(session)[Symbol.asyncIterator]().next());
await refusal(() => show(session, {} as Element));
console.log("closed");
