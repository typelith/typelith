// Unix file descriptors for `h` values: a generated D-Bus module passes and returns a descriptor as a u32 handle
// of a table in lith:native:dbus (never a raw descriptor number). `open` / `pipe` make handles to send; a handle that came
// back from a call (a portal's PipeWire remote, BlueZ's AcquireNotify socket) is read, written and closed here. A handle
// that was sent stays valid (the message carried a duplicate): close it once done.
import { DBusFd } from "lith:native:dbus";

/** A handle of a descriptor: the `h` of a generated D-Bus module is this number. */
export type FdHandle = number;

export const fds = {
  /** Opens `path` (`write`: also for writing, created if missing; `pathOnly`: an `O_PATH` descriptor, which `org.freedesktop.portal.Trash` and other portals that take a file by descriptor want). */
  open(path: string, write = false, pathOnly = false): FdHandle {
    return DBusFd.open(path, write, pathOnly);
  },
  /** A pipe: send `write` to a service, read what it writes from `read`. */
  pipe(): { readonly read: FdHandle; readonly write: FdHandle } {
    const v = DBusFd.pipe();
    return { read: Number(v & 0xffffffffn), write: Number(v >> 32n) };
  },
  /** Up to `max` bytes (at least one: waits for them; empty at end of stream), without blocking the program's thread. */
  read(handle: FdHandle, max = 65536): Promise<Uint8Array> {
    return DBusFd.read(handle, max);
  },
  /** All of `data`. */
  write(handle: FdHandle, data: Uint8Array): Promise<void> {
    return DBusFd.write(handle, data);
  },
  /** Forgets the handle and closes the descriptor. */
  close(handle: FdHandle): void {
    DBusFd.close(handle);
  },
};
