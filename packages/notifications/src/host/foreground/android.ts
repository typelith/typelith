// Android foreground service (@lapisui/notifications/foreground) over `jni` of `lith:ffi` on LapisService:
// keeps the process alive and shows the notification; its taps and actions arrive in interactions() like any other.
import { jni } from "lith:ffi";
import type * as Contract from "../../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { application } from "@typelith/bindgen-android/context";
import { javaError } from "@typelith/bindgen-android/errors";
import { LapisService, LapisService_Listener } from "../../gen/android-foreground.gen.js";
import { checkNotice, encodeActionRow, thousandths } from "../android-map.js";
import { iconBytes } from "../icon.js";

const TYPES = { dataSync: 1, connectedDevice: 16 } as const; // ServiceInfo.FOREGROUND_SERVICE_TYPE_*

const rows = (notice: Contract.Notice): string[] => (notice.actions ?? []).map(encodeActionRow);

export const startForeground: typeof Contract.startForeground = async options => {
  const { notification: notice, stopTitle } = options;
  checkNotice(notice);
  if (stopTitle === "") throw new PlatformError("UNSUPPORTED_OPTION", "a foreground service has a stop button");
  const app = application();
  let over = false; // from then on the service in LapisService is another one
  const ended = Promise.withResolvers<Contract.ForegroundEnd>();
  const started = Promise.withResolvers<void>();
  // Service lifecycle callbacks run on Android's UI thread: timeout: 0 avoids blocking onStartCommand/onDestroy.
  const listener = LapisService_Listener.implement({
    onState(state) {
      if (state === "started") started.resolve();
      else if (state === "app" || state === "user" || state === "timeout" || state === "system") {
        over = true;
        listener.close();
        ended.resolve(state);
      } else {
        listener.close();
        started.reject(new PlatformError("SYSTEM_POLICY", state ?? "foreground service refused"));
      }
    },
  }, 0).ref();
  let token = 0;
  try {
    token = LapisService.reserve(listener);
  } catch (e) {
    listener.close();
    throw javaError(e);
  }
  if (token === 0) {
    listener.close();
    throw new PlatformError("UNSUPPORTED_OPTION", "a foreground service is running");
  }
  try {
    const icon = notice.icon === undefined ? null : await iconBytes(notice.icon);
    await LapisService.start(app, TYPES[options.type], stopTitle, notice.id, notice.title, notice.body ?? null, notice.channelId ?? null, thousandths(notice.progress), rows(notice), icon, token);
    await started.promise;
  } catch (error) {
    try { LapisService.cancelReservation(token); } catch {}
    listener.close();
    throw error instanceof jni.JavaException ? javaError(error) : error;
  }
  const close = async (): Promise<void> => {
    if (!over) LapisService.stop(token);
    await ended.promise;
  };
  let updated: Promise<unknown> = Promise.resolve(); // updates arrive in the order they were made, icon or not
  return {
    ended: ended.promise,
    update: (next: Contract.Notice) => {
      const done = updated.then(async () => {
        if (over) return;
        checkNotice(next);
        const icon = next.icon === undefined ? null : await iconBytes(next.icon);
        if (over) return;
        await LapisService.update(app, token, stopTitle, next.id, next.title, next.body ?? null, next.channelId ?? null, thousandths(next.progress), rows(next), icon);
      });
      updated = done.catch(() => {});
      return done;
    },
    close,
    [Symbol.asyncDispose]: close,
  };
};
