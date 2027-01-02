import * as App from "../../gen/macos.gen.js";
import type * as Contract from "../../contract.d.ts";

const ALERT_FIRST_BUTTON = 1000n; // NSAlertFirstButtonReturn

async function dialog(message: string, isConfirm: boolean): Promise<boolean> {
  using app = await App.NSApplication.getSharedApplication();
  using modal = await App.NSAlert.init();
  await modal.setMessageText(message);
  using ok = await modal.addButtonWithTitle("OK");
  void ok;
  if (isConfirm) {
    using cancel = await modal.addButtonWithTitle("Cancel");
    await cancel.setKeyEquivalent("\u001b");
  }
  const candidates: App.NSWindow[] = [];
  let owner: App.NSWindow | null = null;
  try {
    const main = await app.getMainWindow() ?? await app.getKeyWindow();
    if (main !== null) {
      owner = main;
      candidates.push(main);
    } else {
      const windows = await app.getWindows();
      candidates.push(...windows);
      for (const w of windows) {
        if (await w.getCanBecomeMainWindow()) { owner = w; break; }
      }
    }
    const response = owner !== null
      ? await new Promise<bigint>((resolve, reject) => {
          modal.beginSheetModalForWindowCompletionHandler(owner!, resolve).catch(reject);
        })
      : await modal.runModal();
    return response === ALERT_FIRST_BUTTON;
  } finally {
    for (const w of candidates) w.close();
  }
}

export const alert: typeof Contract.alert = async message => { await dialog(message, false); };
export const confirm: typeof Contract.confirm = async message => dialog(message, true);
