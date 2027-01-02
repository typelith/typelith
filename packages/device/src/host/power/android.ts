// Android: @lapisui/device/power over `jni` of `lith:ffi`.
//   status     the sticky ACTION_BATTERY_CHANGED broadcast (`registerReceiver(null, filter)`, 0 permissions)
//              + PowerManager.getCurrentThermalStatus
//   watch      BroadcastReceiver.extend for ACTION_BATTERY_CHANGED (timeout: 0 on main thread); a new snapshot per broadcast
//   keepAwake    the window's FLAG_KEEP_SCREEN_ON via LapisWindow.keepScreenOn while any lease is open (0 permissions)
import { jni } from "lith:ffi";
import type * as Contract from "../../power/contract.ts";
import { PlatformError } from "@lapisui/capability-types";
import { aborted, latest } from "@lapisui/capability-types/feed";
import { application, systemService } from "@typelith/bindgen-android/context";
import { javaError } from "@typelith/bindgen-android/errors";
import { Context, Intent, IntentFilter, LapisWindow, PowerManager } from "../../gen/android.gen.js";
import { snapshotOf } from "./android-map.js";

const POWER_SERVICE = "power"; // Context.POWER_SERVICE

let appContext: Context | undefined;
const app = (): Context => appContext ??= new Context(application());

function thermal(): number {
  using raw = systemService(POWER_SERVICE);
  if (raw === null) return -1;
  using pm = new PowerManager(raw.as("android.os.PowerManager"));
  return pm.getCurrentThermalStatus();
}

function snapshot(battery: Intent): Contract.PowerStatus {
  return snapshotOf({
    level: battery.getIntExtra("level", -1),
    scale: battery.getIntExtra("scale", -1),
    status: battery.getIntExtra("status", 1),
    plugged: battery.getIntExtra("plugged", 0),
    present: battery.getBooleanExtra("present", true),
    thermal: thermal(),
  });
}

async function register(receiver: jni.JavaObject<"android.content.BroadcastReceiver"> | null): Promise<Intent | null> {
  using filter = IntentFilter.create(Intent.ACTION_BATTERY_CHANGED);
  return await app().registerReceiver(receiver, filter);
}

export const status: typeof Contract.status = async () => {
  try {
    using battery = await register(null);
    if (battery === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
    return snapshot(battery);
  } catch (e) { throw javaError(e); }
};

export const watch: typeof Contract.watch = opts => latest<Contract.PowerStatus>(async (emit, signal) => {
  try {
    // onReceive runs on Android's UI thread: timeout: 0 ensures a busy program never stalls broadcast delivery.
    using Receiver = jni.find("android.content.BroadcastReceiver").extend({
      arguments: [],
      methods: {
        onReceive: {
          arguments: ["android.content.Context?", "android.content.Intent?"], return: "void", timeout: 0,
          call(self, context, intent) {
            using _s = self;
            using _c = context;
            if (intent === null) return;
            using battery = new Intent(intent);
            if (!signal.aborted) emit(snapshot(battery));
          },
        },
      },
    }).ref();
    using receiver = Receiver.create();
    // registering returns the sticky broadcast: the first snapshot; later ones arrive through the receiver
    {
      using first = await register(receiver);
      if (first !== null && !signal.aborted) emit(snapshot(first));
    }
    try {
      await aborted(signal);
    } finally {
      await app().unregisterReceiver(receiver);
    }
  } catch (e) { throw javaError(e); }
}, opts?.signal);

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
  try {
    application();
    if (activeWakeLocks === 0 && !LapisWindow.keepScreenOn(true)) {
      throw new PlatformError("INTERNAL", "Android did not apply keepAwake");
    }
    activeWakeLocks++;
    return new AndroidWakeLock(opts?.signal);
  } catch (e) { throw javaError(e); }
};
