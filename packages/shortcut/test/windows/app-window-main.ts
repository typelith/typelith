// Real Lapis Win32 window e2e for `@lapisui/shortcut` scope: "app" (default) in the VM's console session.
// Built with `lith build` (dev and release) by ../windows.test.mjs.
import { Window, View, Input } from "@lapisui/core";
import { nativeWindow } from "@lapisui/core/window-runtime";
import { open } from "@lapisui/shortcut";
import * as process from "lith:process";
import { existsSync } from "lith:fs";

const out = process.env["LITH_E2E_OUT"] ?? ".";

async function main(): Promise<void> {
  let kCount = 0;
  let tCount = 0;

  // Register app-scope shortcuts (default scope: "app") before opening the window.
  const regK = await open("Ctrl+Alt+K");
  const regT = await open("Ctrl+Alt+T", { scope: "app", allowInTextInput: true });
  void (async () => {
    for await (const _ of regK.presses()) {
      kCount++;
      console.log("activated k " + kCount);
    }
  })();
  void (async () => {
    for await (const _ of regT.presses()) {
      tCount++;
      console.log("activated t " + tCount);
    }
  })();

  const win = Window.open(() => View({
    style: { display: "flex", flexDirection: "column", width: 320, height: 200 },
    children: [
      View({
        role: "button",
        style: { width: 320, height: 100 },
        onFocus: () => console.log("focus button"),
        children: "btn",
      }),
      Input({
        style: { width: 320, height: 100 },
        onFocus: () => console.log("focus input"),
      }),
    ],
  }), { width: 320, height: 200 });

  await win.opened;
  const hwnd = nativeWindow(win);
  console.log("ready " + String(hwnd) + " " + regK.accelerator + " " + regT.accelerator);

  let closedK = false;
  const t0 = performance.now();
  while (!existsSync(out + "/stop") && performance.now() - t0 < 45000) {
    await new Promise<void>((r) => setTimeout(r, 20)); // an idle window presents no frame to wait for
    if (!closedK && existsSync(out + "/close-k")) {
      closedK = true;
      await regK.close();
      console.log("closed k");
    }
  }

  await regK.close();
  await regT.close();
  win.close();
  console.log("done " + kCount + " " + tCount);
}

await main();
