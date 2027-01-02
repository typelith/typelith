// Run by hand in a Lapis app with NSCameraUsageDescription. Grant access, check the live crop, show a QR code, then unplug during a second read or close the window.
import { View, Window, ref, type Element } from "@lapisui/core";
import { open, PlatformError } from "@lapisui/camera";
import { scan } from "@lapisui/camera/scanner";
import { show } from "@lapisui/camera/preview";

const page = ref<Element>();
const win = Window.open(() => <View class="w-full h-full" ref={page} />);
await win.opened;
const session = await open({ facing: "user" });
const hide = show(session, page.value!);
let closed = false;
async function finish(): Promise<void> {
  if (closed) return;
  closed = true;
  try { hide[Symbol.dispose](); } finally { await session.close(); await session.close(); }
}
void win.closed.then(finish);
try {
  const photo = await session.capture();
  const jpeg = (await (await photo.openStream()).getReader().read()).value;
  if (photo.mimeType !== "image/jpeg" || !jpeg || jpeg.length !== photo.size || jpeg[0] !== 255 || jpeg[1] !== 216 ||
      jpeg.at(-2) !== 255 || jpeg.at(-1) !== 217) throw new Error("invalid JPEG");
  console.log("captured JPEG");
  for await (const code of scan(session, { formats: ["qr_code"] })) {
    if (code.format !== "qr_code" || !code.value) throw new Error("unexpected code");
    console.log("read QR");
    break;
  }
  if (!closed) {
    for await (const code of scan(session)) console.log("read", code.format);
  }
} catch (error) {
  if (!(error instanceof PlatformError) || error.code !== "HARDWARE_UNAVAILABLE") throw error;
  console.log(error.code);
} finally { await finish(); }
