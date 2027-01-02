// Shared lazy D-Bus connections over `dbus` of `lith:ffi`: one system and one session connection for the whole program,
// plus `listen` for background signal loops.
import { dbus } from "lith:ffi";

function shared(connect: () => Promise<dbus.Bus>): () => Promise<dbus.Bus> {
  let open: Promise<dbus.Bus> | undefined;
  let current: dbus.Bus | undefined;
  return () => {
    // Synchronous check + assign ensures concurrent callers after a close share the same reconnect promise.
    if (current?.closed) {
      current = undefined;
      open = undefined;
    }
    if (open !== undefined) return open;
    const pending = connect().then(
      bus => {
        if (open === pending) current = bus;
        return bus;
      },
      error => {
        if (open === pending) open = undefined;
        throw error;
      },
    );
    open = pending;
    return pending;
  };
}

export const systemBus = shared(() => dbus.system());
export const sessionBus = shared(() => dbus.session());

/**
 * Runs `on` for every signal until the stream ends or the bus closes. A bus error ends the loop quietly; an error
 * thrown by `on` is logged (`console.error`) and the loop keeps taking later signals.
 */
export async function listen<T>(signals: dbus.Signals<T>, on: (value: T) => void | Promise<void>): Promise<void> {
  using _ = signals;
  while (true) {
    let next: IteratorResult<T, undefined>;
    try {
      next = await signals.next();
    } catch {
      return;
    }
    if (next.done) return;
    try {
      await on(next.value);
    } catch (error) {
      console.error("dbus signal handler failed:", error);
    }
  }
}
