// Android foreground service (@lapisui/notifications/foreground, module notifications_foreground_android): the firmware's
// LapisService keeps the process alive and shows the notification; its taps and actions arrive in interactions() like any other.
import type * as Contract from "../../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { LapisService } from "../../gen/android-foreground.gen.js";
import { checkNotice, encodeActionRow, thousandths } from "../android-map.js";
import { iconBytes } from "../icon.js";
import { foregroundApplicationContext } from "./android-bridge.js";

const TYPES = { dataSync: 1, connectedDevice: 16 } as const; // ServiceInfo.FOREGROUND_SERVICE_TYPE_*

const rows = (notice: Contract.Notice): string[] => (notice.actions ?? []).map(encodeActionRow);

export const startForeground: typeof Contract.startForeground = async options => {
  const { notification: notice, stopTitle } = options;
  checkNotice(notice);
  if (stopTitle === "") throw new PlatformError("UNSUPPORTED_OPTION", "a foreground service has a stop button");
  const app = foregroundApplicationContext();
  let over = false; // from then on the service in LapisService is another one
  const ended = Promise.withResolvers<Contract.ForegroundEnd>();
  const started = Promise.withResolvers<void>();
  const token = LapisService.reserve(state => {
    if (state === "started") started.resolve();
    else if (state === "app" || state === "user" || state === "timeout" || state === "system") {
      over = true;
      ended.resolve(state);
    } else started.reject(new PlatformError("SYSTEM_POLICY", state));
  });
  if (token === 0) throw new PlatformError("UNSUPPORTED_OPTION", "a foreground service is running");
  try {
    const icon = notice.icon === undefined ? undefined : await iconBytes(notice.icon);
    LapisService.start(app, TYPES[options.type], stopTitle, notice.id, notice.title, notice.body, notice.channelId, thousandths(notice.progress), rows(notice), icon, token);
    await started.promise;
  } catch (error) {
    LapisService.cancelReservation(token);
    throw error;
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
        const icon = next.icon === undefined ? undefined : await iconBytes(next.icon);
        if (over) return;
        LapisService.update(app, token, stopTitle, next.id, next.title, next.body, next.channelId, thousandths(next.progress), rows(next), icon);
      });
      updated = done.catch(() => {});
      return done;
    },
    close,
    [Symbol.asyncDispose]: close,
  };
};
