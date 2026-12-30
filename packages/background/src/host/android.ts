import { createAndroidBinding } from "@typelith/bindgen-android";
import { PlatformError } from "@lapisui/capability-types";
import type * as Contract from "../contract.d.ts";
import { LapisJobService, installTransport } from "../gen/android.gen.js";
import { JNI_TABLE } from "../gen/android.jni.gen.js";
import { jobOptions, taskEntry, validId } from "./android-map.js";

const bind = createAndroidBinding(JNI_TABLE, installTransport);

function check(status: number): void {
  if (status !== 0) throw new PlatformError(status === 1 ? "UNSUPPORTED_OPTION" : "SYSTEM_POLICY");
}

export const schedule: typeof Contract.schedule = async (id, options) => {
  validId(id);
  const job = jobOptions(options);
  bind();
  check(LapisJobService.schedule(id, job.delay, job.period, job.network, job.charging, job.media));
};

export const cancel: typeof Contract.cancel = async id => {
  validId(id);
  bind();
  check(LapisJobService.cancel(id));
};

/** Called by the generated task root. The JNI listener keeps even an idle promise alive. */
export async function run(module: object): Promise<void> {
  const entry = taskEntry(module);
  const controller = new AbortController();
  bind();
  const id = LapisJobService.begin(() => controller.abort());
  if (!id) throw new PlatformError("INTERNAL", "No active background task");
  await entry({ id, signal: controller.signal });
}
