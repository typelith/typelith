// Android: @lapisui/biometrics over `jni` of `lith:ffi` on framework BiometricManager + BiometricPrompt (0 AndroidX, no handwritten Java).
import { jni } from "lith:ffi";
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { activity, application, systemService } from "@typelith/bindgen-android/context";
import { javaError } from "@typelith/bindgen-android/errors";
import {
  BiometricManager, BiometricPrompt_Builder, CancellationSignal, Context, DialogInterface_OnClickListener,
} from "../gen/android.gen.js";
import { outcomeOfError, statusOf } from "./android-map.js";

const BIOMETRIC_SERVICE = "biometric"; // Context.BIOMETRIC_SERVICE

let appContext: Context | undefined;
const app = (): Context => appContext ??= new Context(application());

export const status: typeof Contract.status = async () => {
  try {
    using raw = systemService(BIOMETRIC_SERVICE);
    if (raw === null) return "unavailable";
    using bm = new BiometricManager(raw.as("android.hardware.biometrics.BiometricManager"));
    return statusOf(bm.canAuthenticate());
  } catch (error) {
    throw javaError(error);
  }
};

export const authenticate: typeof Contract.authenticate = async options => {
  if (!options.reason) throw new PlatformError("UNSUPPORTED_OPTION", "reason is required");
  try {
    using act = activity();
    using actCtx = act === null ? null : act.as("android.content.Context");
    using executor = app().getMainExecutor();
    if (executor === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
    using builder = BiometricPrompt_Builder.create(actCtx ?? application());
    const done = Promise.withResolvers<boolean | null>();
    let settled = false;
    const settle = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      fn();
    };
    using _t = builder.setTitle(options.reason);
    // Both callbacks run on the main executor (UI thread): timeout: 0 keeps the UI non-blocking.
    using negListener = options.policy === "biometric-or-credential" ? null : DialogInterface_OnClickListener.implement({
      onClick(dialog) {
        dialog?.close();
        settle(() => done.resolve(null));
      },
    }, 0).ref();
    using _opt = negListener === null
      ? builder.setDeviceCredentialAllowed(true)
      : builder.setNegativeButton(options.cancelLabel ?? "Cancel", executor, negListener);
    using prompt = builder.build();
    using cancel = CancellationSignal.create();
    using cbExt = jni.find("android.hardware.biometrics.BiometricPrompt$AuthenticationCallback").extend({
      arguments: [],
      methods: {
        onAuthenticationError: {
          arguments: ["int", "java.lang.CharSequence?"], return: "void", timeout: 0,
          call(self, code, errSeq) {
            self.close();
            using _s = errSeq;
            const outcome = outcomeOfError(code);
            if (outcome === "hardware-unavailable") {
              settle(() => done.reject(new PlatformError("HARDWARE_UNAVAILABLE", errSeq?.toString() ?? `biometric error ${code}`)));
            } else if (outcome === "locked") {
              settle(() => done.reject(new PlatformError("LOCKED", errSeq?.toString() ?? `biometric error ${code}`)));
            } else {
              settle(() => done.resolve(outcome));
            }
          },
        },
        onAuthenticationFailed: {
          arguments: [], return: "void", timeout: 0,
          call(self) {
            // Single unrecognized touch: Android keeps the prompt open for retry until Succeeded or Error.
            self.close();
          },
        },
        onAuthenticationSucceeded: {
          arguments: ["android.hardware.biometrics.BiometricPrompt$AuthenticationResult?"], return: "void", timeout: 0,
          call(self, result) {
            self.close();
            result?.close();
            settle(() => done.resolve(true));
          },
        },
      },
    }).ref();
    using cb = cbExt.create();
    prompt.authenticate(cancel, executor, cb);
    return await done.promise;
  } catch (error) {
    throw javaError(error);
  }
};
