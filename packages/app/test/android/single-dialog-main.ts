// E2E program for @lapisui/app single-instance activation handoff and @lapisui/app/dialog AlertDialog.
import { acquireSingleInstance } from "@lapisui/app";
import { alert, confirm } from "@lapisui/app/dialog";
import { logLine } from "../../../bindgen-android/test-support/log.js";

async function main(): Promise<void> {
  const inst = await acquireSingleInstance();
  logLine("primary " + JSON.stringify(inst.isPrimary));
  if (!inst.isPrimary) return;

  // 1. Wait for a second launch handed off via LapisActivity singleTask onNewIntent
  const iter = inst.activations[Symbol.asyncIterator]();
  logLine("ready_activation");
  const act = await iter.next();
  logLine("activation " + JSON.stringify(act.done ? null : act.value.args));
  await inst.close();

  // 2. Native AlertDialog alert()
  logLine("showing_alert");
  await alert("Test Alert Message");
  logLine("alert_done");

  // 3. Native AlertDialog confirm() -> OK (true)
  logLine("showing_confirm_ok");
  const ok = await confirm("Test Confirm OK?");
  logLine("confirm_ok " + JSON.stringify(ok));

  // 4. Native AlertDialog confirm() -> Cancel (false)
  logLine("showing_confirm_cancel");
  const cancel = await confirm("Test Confirm Cancel?");
  logLine("confirm_cancel " + JSON.stringify(cancel));

  logLine("done");
}

main().catch((e: unknown) => { logLine("error " + String(e)); });
