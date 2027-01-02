// Android: @lapisui/background over `jni` of `lith:ffi` on LapisJobService (JobService + Boot BroadcastReceiver).
import { PlatformError } from "@lapisui/capability-types";
import { javaError } from "@typelith/bindgen-android/errors";
import type * as Contract from "../contract.d.ts";
import { LapisJobService, LapisJobService_StopListener } from "../gen/android.gen.js";
import { jobOptions, taskEntry, validId } from "./android-map.js";

function check(status: number): void {
  if (status !== 0) throw new PlatformError(status === 1 ? "UNSUPPORTED_OPTION" : "SYSTEM_POLICY");
}

export const schedule: typeof Contract.schedule = async (id, options) => {
  validId(id);
  const job = jobOptions(options);
  try {
    check(await LapisJobService.schedule(id, job.delay, job.period, job.network, job.charging, job.media));
  } catch (e) {
    throw javaError(e);
  }
};

export const cancel: typeof Contract.cancel = async id => {
  validId(id);
  try {
    check(await LapisJobService.cancel(id));
  } catch (e) {
    throw javaError(e);
  }
};

/** Called by the generated task root. The ref'd JNI listener keeps even an idle promise alive until the job stops. */
export async function run(module: object): Promise<void> {
  const entry = taskEntry(module);
  const controller = new AbortController();
  // onStopJob runs on the :task process main thread and then awaits done.await(); timeout: 0 avoids blocking it.
  using stopListener = LapisJobService_StopListener.implement({
    onStop() { controller.abort(); },
  }, 0).ref();
  const id = LapisJobService.begin(stopListener);
  if (!id) throw new PlatformError("INTERNAL", "No active background task");
  await entry({ id, signal: controller.signal });
}
