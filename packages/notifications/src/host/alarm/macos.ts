import { PlatformError } from "@lapisui/capability-types";
import type * as Contract from "../../contract.d.ts";
import { addNotice, getPermission, removeNotice } from "../macos.js";
import { alarmInterval } from "../macos-map.js";

export const canScheduleExactAlarms: typeof Contract.canScheduleExactAlarms = async () => {
  return await getPermission() === "granted";
};

export const scheduleExact: typeof Contract.scheduleExact = async (notice, epochMs) => {
  alarmInterval(epochMs, Date.now());
  await addNotice(notice, epochMs);
};

export const cancelExact: typeof Contract.cancelExact = async id => {
  if (id === "") throw new PlatformError("UNSUPPORTED_OPTION", "an alarm id is required");
  await removeNotice(id, false);
};
