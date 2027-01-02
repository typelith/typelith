import { PlatformError } from "@lapisui/capability-types";
import type * as Contract from "../../contract.d.ts";
import { addNotice, permission, removeNotice } from "../macos.js";
import { alarmInterval } from "../macos-map.js";

export const available: typeof Contract.available = async () => {
  return await permission.get() === "granted";
};

export const schedule: typeof Contract.schedule = async (notice, epochMs) => {
  alarmInterval(epochMs, Date.now());
  await addNotice(notice, epochMs);
};

export const cancel: typeof Contract.cancel = async id => {
  if (id === "") throw new PlatformError("UNSUPPORTED_OPTION", "an alarm id is required");
  await removeNotice(id, false);
};
