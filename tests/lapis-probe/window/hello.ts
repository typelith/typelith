// Minimal native window probe; declarations come from the selected archive.
// Use the same session-aware host accessor as the reload probe.
import { getNativeHost } from "../../../packages/lapis/src/host/native/native.js";

function main(): void {
  const host = getNativeHost();
  let frames = 0;
  let first = 0;
  let last = 0;
  host.startNotified(640, 400, 1, 0x202020ff, 1024, () => {
    const now = performance.now();
    if (frames === 0) first = now;
    last = now;
    frames++;
    host.acknowledge();
  });
  host.create(1);
  host.setRoot(1);
  host.setBox(1, 24, 24, 592, 352);
  host.setPaint(1, 0x406080ff, 16);
  host.setText(1, "Hello from lith / Metal", 32, 72, 24, 0xffffffff);
  host.commit();
  setTimeout(() => {
    console.log("callbacks", frames, "elapsed-ms", last - first);
    console.log("callback-hz", (frames - 1) * 1000 / (last - first));
    console.log("frames-done", host.framesDone(), "checksum", host.checksum());
    host.stop();
  }, 10000);
}
main();
