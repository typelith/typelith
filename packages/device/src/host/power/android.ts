// Android: @lapisui/device/power over the real JNI bridge (@typelith/bindgen-android). The bindings (../../gen/android.gen.ts) are
// `lith bindgen android` of bindgen/android/gen.sh (android.jar API 29 + lith.lapis.LapisContext).
//   powerStatus  the sticky ACTION_BATTERY_CHANGED broadcast (`registerReceiver(null, filter)` registers nothing, 0 permissions)
//                + PowerManager.getCurrentThermalStatus (Context.getSystemService through bindgen's `--cast`)
//   watchPower   a BroadcastReceiver for ACTION_BATTERY_CHANGED: the woven shim (`--weave`: lith.callbacks.Lith_… forwards onReceive to a
//                TS function); a new snapshot per broadcast, thermal read at that time (thermal alone does not wake the feed)
//   keepAwake    the window's FLAG_KEEP_SCREEN_ON while any lease is open (0 permissions): the screen stays on, as on every platform
import type * as Contract from "../../power/contract.ts";
import { PlatformError } from "@lapisui/capability-types";
import { Intent, IntentFilter, LapisWindow, Lith_android_content_BroadcastReceiver, type Context } from "../../gen/android.gen.js";
import { applicationContext } from "../android-bridge.js";
import { latest } from "@lapisui/capability-types/feed";
import { snapshotOf } from "./android-map.js";

// Every native object is a GlobalRef until its handle is closed (a Lease; closing is a synchronous JNI release): the temporaries
// below are closed as soon as they are read, so a long watchPower does not grow the reference table.
const POWER_SERVICE = "power"; // Context.POWER_SERVICE

function thermal(app: Context): number {
  const pm = app.getSystemServiceAsPowerManager(POWER_SERVICE);
  if (pm === undefined) return -1;
  try { return pm.getCurrentThermalStatus(); } finally { void pm.close(); }
}

/** Reads the broadcast and closes it (and the Context handed to a receiver). */
function snapshot(app: Context, battery: Intent): Contract.PowerStatus {
  try {
    return snapshotOf({
    level: battery.getIntExtra("level", -1),
    scale: battery.getIntExtra("scale", -1),
    status: battery.getIntExtra("status", 1),
    plugged: battery.getIntExtra("plugged", 0),
    present: battery.getBooleanExtra("present", true),
    thermal: thermal(app),
    });
  } finally {
    void battery.close();
  }
}

/** Registers `receiver` (none: just read the sticky broadcast) for ACTION_BATTERY_CHANGED. */
function register(app: Context, receiver: Lith_android_content_BroadcastReceiver | undefined): Intent | undefined {
  const filter: IntentFilter = IntentFilter.initString(Intent.ACTION_BATTERY_CHANGED());
  try { return app.registerReceiver(receiver, filter); } finally { void filter.close(); }
}

export const powerStatus: typeof Contract.powerStatus = async () => {
  const battery = register(applicationContext(), undefined);
  if (battery === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE");
  return snapshot(applicationContext(), battery);
};

export const watchPower: typeof Contract.watchPower = () => latest<Contract.PowerStatus>(async (emit, signal) => {
  const app = applicationContext();
  const receiver = Lith_android_content_BroadcastReceiver.from((context, intent) => {
    if (context !== undefined) void context.close();
    if (intent === undefined) return;
    if (signal.aborted) void intent.close(); else emit(snapshot(app, intent));
  });
  // registering returns the sticky broadcast: the first snapshot; later ones arrive through the receiver
  const first = register(app, receiver);
  try {
    if (first !== undefined) emit(snapshot(app, first));
    if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
  } finally {
    app.unregisterReceiver(receiver);
    await receiver.close();
  }
});

let activeWakeLocks = 0;

class AndroidWakeLock implements Contract.WakeLock {
  readonly released: Promise<"closed" | "revoked" | "lost">;
  readonly #resolve: (reason: "closed" | "revoked" | "lost") => void;
  readonly #signal: AbortSignal | undefined;
  readonly #onAbort: () => void;
  #closing: Promise<void> | undefined = undefined;
  #done = false;

  constructor(signal?: AbortSignal) {
    const { promise, resolve } = Promise.withResolvers<"closed" | "revoked" | "lost">();
    this.released = promise;
    this.#resolve = resolve;
    this.#signal = signal;
    this.#onAbort = () => { void this.close().catch(() => {}); };
    signal?.addEventListener("abort", this.#onAbort, { once: true });
  }

  close(): Promise<void> { return this.#closing ??= this.#release(); }

  async #release(): Promise<void> {
    if (this.#done) return;
    this.#done = true;
    this.#signal?.removeEventListener("abort", this.#onAbort);
    if (activeWakeLocks > 0 && --activeWakeLocks === 0) {
      LapisWindow.keepScreenOn(false);
    }
    this.#resolve("closed");
  }

  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

export const keepAwake: typeof Contract.keepAwake = async (opts) => {
  opts?.signal?.throwIfAborted();
  applicationContext();
  if (activeWakeLocks === 0 && !LapisWindow.keepScreenOn(true)) {
    throw new PlatformError("INTERNAL", "Android did not apply keepAwake");
  }
  activeWakeLocks++;
  return new AndroidWakeLock(opts?.signal);
};
