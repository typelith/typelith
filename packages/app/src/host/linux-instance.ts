import { PlatformError } from "@lapisui/capability-types";
import { DBusError, type DBusExport, type ExportHandler, type ExportedCall } from "@typelith/bindgen-dbus";
import { republish } from "@typelith/bindgen-dbus/service";
import { hash, toHex } from "lith:crypto";
import { argv, cwd } from "lith:process";
import type * as Contract from "../contract.d.ts";
import { DBus, Instance } from "../gen/linux.gen.js";
import { DBUS_EXPORT_DECLS } from "../gen/linux.dbus-export.gen.js";
import { SESSION, transport, busError } from "./linux-dbus.js";
import { appInfo, launchPath, launched } from "./linux-files.js";
import { queuedFeed } from "@lapisui/capability-types/feed";

// Encode the program's path for bare applications. Never collapse two punctuation characters to the same bus name.
function identity(scope?: string): string {
  const id = appInfo().id;
  if (id && /^[A-Za-z_][A-Za-z_0-9]*(\.[A-Za-z_][A-Za-z_0-9]*)+$/.test(id))
    return scope === undefined ? id : id + ".x" + toHex(hash("sha256", scope));
  const app = id ?? launchPath();
  return "org.lapis.Instance.x" + toHex(hash("sha256", scope === undefined ? app : app + "\0" + scope));
}

export async function acquireSingleInstance(opts: { args?: readonly string[]; scope?: string } = {}): Promise<Contract.Instance> {
  const name = identity(opts.scope);
  const path = "/" + name.split(".").join("/");
  try {
    const bus = DBus.proxy(SESSION, "org.freedesktop.DBus", "/org/freedesktop/DBus");
    let closed = false;
    let lost = false;
    let objects: DBusExport | null = null;
    const activations = queuedFeed<Contract.Activation>(async () => {
      closed = true;
      if (objects === null) return; // the bus is away, and the name with it
      try { await bus.releaseName(name); } finally { objects.close(); }
    }, { discardOnClose: true });
    const handler: ExportHandler = {
      call(call: ExportedCall) {
        const args: string[] = [];
        if (call.member === "Forward" || call.member === "Open") {
          const count = call.args.count(8);
          for (let i = 0; i < count; i++) args.push(call.args.str());
        } else if (call.member !== "Activate") {
          throw new DBusError("org.freedesktop.DBus.Error.NotSupported", "No application actions");
        }
        launched(args, call.member === "Forward" ? call.args.str() : "/"); // Open brings URIs
        activations.push({ args });
        return new Uint8Array();
      },
      ended() {
        if (objects === null) { lost = true; return; } // RequestName may already have succeeded
        if (closed) return;
        objects = null;
        restart();
      },
    };
    function restart(): void {
      void republish(name, async () => {
        if (await own(true)) return;
        console.error(`${name}: another process became the primary instance while the session bus was away`);
        activations.end();
      }, () => closed);
    }
    /** False: another process has the name. */
    async function own(retry: boolean): Promise<boolean> {
      lost = false;
      const exported = transport.exportObjects(SESSION, handler);
      try {
        // Publish before RequestName: a second process can call as soon as the daemon grants ownership.
        for (const iface of ["org.freedesktop.Application", "org.lapis.Instance"]) exported.register(path, DBUS_EXPORT_DECLS[iface]!);
        const result = await bus.requestName(name, 4); // DO_NOT_QUEUE
        if (result !== 1 && result !== 3) throw new PlatformError("INTERNAL", "unexpected name ownership response");
        if (result === 1 && !closed) {
          if (!lost) objects = exported;
          else if (retry) throw new Error("session bus closed during RequestName");
          else restart();
          return true;
        }
        if (result === 1 && !lost) await bus.releaseName(name); // closed in the meantime
        exported.close();
        return result === 1;
      } catch (error) {
        exported.close();
        throw error;
      }
    }
    if (!await own(false)) {
      await Instance.proxy(SESSION, name, path).forward(opts.args ?? argv.slice(2), cwd());
      return { isPrimary: false };
    }
    return { isPrimary: true, activations, close: () => activations.close(), [Symbol.asyncDispose]: () => activations.close() };
  } catch (error) { throw busError(error); }
}
acquireSingleInstance satisfies typeof Contract.acquireSingleInstance;
