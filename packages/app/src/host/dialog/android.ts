// Android (@lapisui/app/dialog): framework AlertDialog.Builder directly on the UI thread (--main).
import { jni } from "lith:ffi";
import type * as Contract from "../../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { activity, application } from "@typelith/bindgen-android/context";
import { javaError } from "@typelith/bindgen-android/errors";
import {
  Activity,
  AlertDialog_Builder,
  DialogInterface_OnClickListener,
  DialogInterface_OnDismissListener,
  R_string,
} from "../../gen/android-dialog.gen.js";

async function runDialog(message: string, isConfirm: boolean): Promise<boolean> {
  application();
  const rawAct = activity();
  if (rawAct === null) throw new PlatformError("INTERNAL", "no foreground Activity to present dialog");
  using act = new Activity(rawAct);
  if (act.isFinishing() || act.isDestroyed()) throw new PlatformError("INTERNAL", "no foreground Activity to present dialog");

  const result = Promise.withResolvers<boolean>();
  let confirmed = false;
  // DialogInterface callbacks run on Android's UI thread: timeout: 0 ensures button taps never stall the UI.
  // Resolve only in onDismiss (Android always fires onDismiss last after onClick/onCancel) so no callback is closed while still invoked.
  using onPositive = DialogInterface_OnClickListener.implement({
    onClick(d, _which) {
      d?.close();
      confirmed = true;
    },
  }, 0).ref();
  using onNegative = isConfirm ? DialogInterface_OnClickListener.implement({
    onClick(d, _which) {
      d?.close();
      confirmed = false;
    },
  }, 0).ref() : undefined;
  using onDismiss = DialogInterface_OnDismissListener.implement({
    onDismiss(d) {
      d?.close();
      result.resolve(confirmed);
    },
  }, 0).ref();

  try {
    using actCtx = act.as("android.content.Context");
    using builder = await AlertDialog_Builder.create(actCtx);
    using _m = await builder.setMessage(message);
    using _p = await builder.setPositiveButton(R_string.ok, onPositive);
    using _d = await builder.setOnDismissListener(onDismiss);
    if (onNegative !== undefined) { using _n = await builder.setNegativeButton(R_string.cancel, onNegative); }
    using _dialog = await builder.show();
    return await result.promise;
  } catch (e) {
    throw e instanceof jni.JavaException ? javaError(e) : e;
  }
}

export const alert: typeof Contract.alert = async message => {
  await runDialog(message, false);
};

export const confirm: typeof Contract.confirm = async message => runDialog(message, true);
