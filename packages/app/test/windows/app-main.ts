// Built for Windows by ../windows.test.mjs and run in the VM's console session; PowerShell checks the known folders,
// the Run key and the URL handler the test registered.
import {
  autostart, dirs, info, launches, locale, openSettings, openUrl, setBadge, singleInstance, PlatformError,
} from "@lapisui/app";
import { alert, confirm } from "@lapisui/app/dialog";
import { requestReview } from "@lapisui/app/review";
import { dlopen } from "lith:ffi";
import { argv } from "lith:process";

const [step, value, extra] = argv.slice(2);
try {
  if (step === "dirs") {
    console.log("info " + JSON.stringify(await info()));
    console.log("dirs " + JSON.stringify(await dirs()));
  } else if (step === "open") {
    console.log("opened " + String(await openUrl(value!)));
  } else if (step === "open-file") {
    console.log("opened " + String(await openUrl(value!)));
  } else if (step === "autostart-on") {
    await autostart.set(true, { args: ["--hidden", "a b"] });
    console.log("autostart " + String(await autostart.get()));
  } else if (step === "autostart-status") {
    console.log("autostart " + String(await autostart.get()));
  } else if (step === "autostart-off") {
    await autostart.set(false);
    console.log("autostart " + String(await autostart.get()));
  } else if (step === "settings") {
    await openSettings();
  } else if (step === "badge") {
    await setBadge(3);
  } else if (step === "review") {
    await requestReview();
  } else if (step === "locale") {
    console.log("locale " + JSON.stringify(await locale()));
  } else if (step === "single-primary") {
    const inst = await singleInstance();
    if (inst === null) { console.log("not-primary"); }
    else {
      const feed = launches();
      const it = feed[Symbol.asyncIterator]();
      // Drain this process's own CLI launch ("single-primary", timeout) before waiting for the secondary.
      await it.next();
      console.log("primary-ready");
      const timeout = new Promise<"timeout">(resolve => setTimeout(() => resolve("timeout"), Number(value ?? "15000")));
      const got = await Promise.race([it.next(), timeout]);
      if (got === "timeout") console.log("primary-timeout");
      else if (!got.done) console.log("activation " + JSON.stringify({ args: got.value.args }));
      await feed.close();
      await inst.close();
      console.log("primary-closed");
    }
  } else if (step === "single-secondary") {
    // `default`: the program's own arguments
    const inst = await singleInstance(value === "default" ? {} : { args: [value ?? "arg1", extra ?? "arg2"] });
    console.log("secondary " + String(inst !== null));
    if (inst !== null) await inst.close();
  } else if (step === "alert") {
    const shown = alert(value ?? "Hello TaskDialog");
    // what the dialog needs is not on this thread, on which the program goes on meanwhile
    const kernel = dlopen("kernel32.dll", { GetCurrentActCtx: { arguments: ["buffer"], return: "int32" } }), context = new Uint8Array(8);
    await new Promise<void>(resolve => setTimeout(() => resolve(), 100));
    kernel.functions.GetCurrentActCtx(context);
    await shown;
    console.log("alert-ok " + String(new DataView(context.buffer).getBigUint64(0, true)));
  } else if (step === "confirm") {
    const ok = await confirm(value ?? "Confirm TaskDialog");
    console.log("confirm " + String(ok));
  }
} catch (e) {
  console.log("error " + (e instanceof PlatformError ? e.code : e instanceof TypeError ? "TypeError" : String(e)));
}
