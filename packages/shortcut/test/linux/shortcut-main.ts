// @lapisui/shortcut on Linux, end to end (test/linux.test.mjs builds this with `lith build`, dev and release): global shortcuts
// as X11 passive grabs against a real Xvfb, the typed errors of the paths that are not there.
import { PlatformError, registerShortcut } from "@lapisui/shortcut";
import * as process from "lith:process";

const step = process.argv[2] ?? "";

async function code(run: () => Promise<unknown>): Promise<string> {
  try { await run(); return "ok"; } catch (e) { return e instanceof PlatformError ? e.code : "other"; }
}

async function main(): Promise<void> {
  switch (step) {
    case "hold": {
      // grabs Ctrl+Alt+K and waits for three activations (the test presses it plain, with CapsLock on, and with NumLock on)
      let count = 0;
      let wake: () => void = () => {};
      const reg = await registerShortcut("Ctrl+Alt+K", () => { count++; console.log("activated", count); if (count === 3) wake(); }, { scope: "global" });
      console.log("ready", reg.effectiveAccelerator);
      await new Promise<void>(resolve => { wake = resolve; setTimeout(resolve, 40000); });
      await reg.close();
      console.log("closed after", count);
      break;
    }
    case "grab": {
      // registers Ctrl+Alt+K and releases it at once: ok when the key is free, SYSTEM_POLICY when another client holds it
      let reg: { close(): Promise<void> } | undefined;
      const result = await code(async () => { reg = await registerShortcut("Ctrl+Alt+K", () => {}, { scope: "global" }); });
      console.log("grab", result);
      await reg?.close();
      break;
    }
    case "twice": {
      const a = await registerShortcut("Ctrl+Shift+F5", () => {}, { scope: "global" });
      console.log("first", a.effectiveAccelerator);
      console.log("second", await code(() => registerShortcut("Shift+Ctrl+F5", () => {}, { scope: "global" })));
      await a.close();
      console.log("again", await code(async () => { const r = await registerShortcut("Ctrl+Shift+F5", () => {}, { scope: "global" }); await r.close(); }));
      break;
    }
    case "errors": {
      let a1: { close(): Promise<void> } | undefined;
      let a2: { close(): Promise<void> } | undefined;
      const r1 = await code(async () => { a1 = await registerShortcut("Ctrl+K", () => {}); });
      const r2 = await code(async () => { a2 = await registerShortcut("Ctrl+K", () => {}, { scope: "app" }); });
      await a1?.close();
      await a2?.close();
      console.log("app scope", r1, r2);
      console.log("no key", await code(() => registerShortcut("Ctrl+", () => {}, { scope: "global" })));
      console.log("unknown key", await code(() => registerShortcut("Ctrl+Nonesuch", () => {}, { scope: "global" })));
      console.log("global", await code(() => registerShortcut("Ctrl+Alt+K", () => {}, { scope: "global" })));
      break;
    }
  }
}

await main();
