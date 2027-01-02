// Run on a session bus with no notification server: every entry point reports a typed UNSUPPORTED_OS.
import { PlatformError, interactions, permission, show } from "@lapisui/notifications";

async function code(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
    return "ok";
  } catch (e) {
    return e instanceof PlatformError ? e.code : String(e);
  }
}

console.log("permission", await code(() => permission.get()));
console.log("show", await code(() => show({ id: "a", title: "t" })));
const feed = interactions();
console.log("interactions", await code(() => feed[Symbol.asyncIterator]().next()));
