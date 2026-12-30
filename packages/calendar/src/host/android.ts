// Android: @lapisui/calendar main entry: zero-permission ACTION_INSERT handoff to the system calendar editor.
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { Intent, Uri } from "../gen/android.gen.js";
import { applicationContext } from "./android-bridge.js";

const ACTION_INSERT = "android.intent.action.INSERT";
const EVENTS_URI = "content://com.android.calendar/events";
const FLAG_ACTIVITY_NEW_TASK = 0x10000000;

export const presentAddEventDialog: typeof Contract.presentAddEventDialog = async event => {
  if (!event.title || !Number.isFinite(event.startMs) || !Number.isFinite(event.endMs) || event.endMs < event.startMs) {
    throw new PlatformError("UNSUPPORTED_OPTION", "invalid calendar event");
  }
  const app = applicationContext();
  const uri = Uri.parse(EVENTS_URI);
  if (uri === undefined) throw new PlatformError("INTERNAL");
  const intent = Intent.initStringUri(ACTION_INSERT, uri);
  try {
    intent.addFlags(FLAG_ACTIVITY_NEW_TASK);
    intent.putExtraStringString("title", event.title);
    intent.putExtraStringLong("beginTime", BigInt(Math.round(event.startMs)));
    intent.putExtraStringLong("endTime", BigInt(Math.round(event.endMs)));
    if (event.location !== undefined) intent.putExtraStringString("eventLocation", event.location);
    app.startActivity(intent);
    return "handed-off";
  } catch (e) {
    if (e instanceof Error && /ActivityNotFoundException/.test(e.message)) {
      throw new PlatformError("HARDWARE_UNAVAILABLE", "no calendar app installed");
    }
    throw e;
  } finally {
    void intent.close();
    void uri.close();
  }
};
