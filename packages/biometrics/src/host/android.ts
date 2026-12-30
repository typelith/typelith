// Android: @lapisui/biometrics over the real JNI bridge (@typelith/bindgen-android): framework BiometricManager +
// BiometricPrompt (0 AndroidX; woven AuthenticationCallback).
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { BiometricPrompt_Builder, CancellationSignal, Lith_android_hardware_biometrics_BiometricPrompt_2AuthenticationCallback } from "../gen/android.gen.js";
import { applicationContext, currentActivity } from "./android-bridge.js";
import { outcomeOfError, statusOf } from "./android-map.js";

const BIOMETRIC_SERVICE = "biometric"; // Context.BIOMETRIC_SERVICE

export const status: typeof Contract.status = async () => {
  const bm = applicationContext().getSystemService(BIOMETRIC_SERVICE);
  if (bm === undefined) return "unavailable";
  try { return statusOf(bm.canAuthenticate()); } finally { void bm.close(); }
};

export const authenticate: typeof Contract.authenticate = async options => {
  if (!options.reason) throw new PlatformError("UNSUPPORTED_OPTION", "reason is required");
  const app = applicationContext();
  const act = currentActivity();
  const ctx = act ?? app;
  const executor = app.getMainExecutor();
  if (executor === undefined) {
    void act?.close();
    throw new PlatformError("HARDWARE_UNAVAILABLE");
  }
  const builder = BiometricPrompt_Builder.init(ctx);
  try {
    let onNegative: (() => void) | undefined;
    builder.setTitle(options.reason);
    if (options.policy === "biometric-or-credential") {
      builder.setDeviceCredentialAllowed(true);
    } else {
      builder.setNegativeButton(options.cancelLabel ?? "Cancel", executor, dialog => {
        void dialog?.close();
        onNegative?.();
      });
    }
    const prompt = builder.build();
    const cancel = CancellationSignal.init();
    return await new Promise<Contract.BiometricOutcome>((resolve, reject) => {
      let settled = false;
      const done = (fn: () => void): void => {
        if (settled) return;
        settled = true;
        void cb.close();
        void cancel.close();
        void prompt.close();
        void executor.close();
        void act?.close();
        fn();
      };
      onNegative = () => { done(() => resolve("cancelled")); };
      const cb = Lith_android_hardware_biometrics_BiometricPrompt_2AuthenticationCallback.from(
        (code, msg) => {
          const outcome = outcomeOfError(code);
          if (outcome === "hardware-unavailable") {
            done(() => reject(new PlatformError("HARDWARE_UNAVAILABLE", msg ?? `biometric error ${code}`)));
          } else {
            done(() => resolve(outcome));
          }
        },
        () => {
          // Single unrecognized touch: Android keeps the prompt open for retry until Succeeded or Error.
        },
        result => {
          void result?.close();
          done(() => resolve("authenticated"));
        },
      );
      try {
        prompt.authenticate(cancel, executor, cb);
      } catch (e) {
        done(() => reject(e));
      }
    });
  } catch (e) {
    void executor.close();
    void act?.close();
    throw e;
  } finally {
    void builder.close();
  }
};
