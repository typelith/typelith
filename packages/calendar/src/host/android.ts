// Android: @lapisui/calendar main entry over `jni` of `lith:ffi`: zero-permission ACTION_INSERT handoff to the system calendar editor.
import { jni } from "lith:ffi";
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { application } from "@typelith/bindgen-android/context";
import { javaError, javaErrorName } from "@typelith/bindgen-android/errors";
import { Context, Intent, Uri } from "../gen/android.gen.js";

const EVENTS_URI = "content://com.android.calendar/events";

let appContext: Context | undefined;
const app = (): Context => appContext ??= new Context(application());

export const addEvent: typeof Contract.addEvent = async event => {
  if (!event.title || !Number.isFinite(event.startMs) || !Number.isFinite(event.endMs) || event.endMs < event.startMs) {
    throw new PlatformError("UNSUPPORTED_OPTION", "invalid calendar event");
  }
  try {
    using uri = Uri.parse(EVENTS_URI);
    if (uri === null) throw new PlatformError("INTERNAL");
    using intent = Intent.create(Intent.ACTION_INSERT, uri);
    using _f = intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    using _t = intent.putExtra("title", event.title);
    using _b = intent.putExtraStringLong("beginTime", BigInt(Math.round(event.startMs)));
    using _e = intent.putExtraStringLong("endTime", BigInt(Math.round(event.endMs)));
    if (event.location !== undefined) { using _l = intent.putExtra("eventLocation", event.location); }
    app().startActivity(intent);
    return "handed-off";
  } catch (e) {
    if (javaErrorName(e) === "android.content.ActivityNotFoundException") {
      throw new PlatformError("HARDWARE_UNAVAILABLE", "no calendar app installed");
    }
    throw e instanceof jni.JavaException ? javaError(e) : e;
  }
};
