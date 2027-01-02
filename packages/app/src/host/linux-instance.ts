import { dbus } from "lith:ffi";
import { sessionBus } from "@typelith/bindgen-dbus/bus";
import { busError, dbusErrorName } from "@typelith/bindgen-dbus/errors";
import { republish } from "@typelith/bindgen-dbus/service";
import { hash, toHex } from "lith:crypto";
import { cwd } from "lith:process";
import type { Lease, UserAction } from "@lapisui/capability-types";
import { activationArgs, instanceDigest } from "./instance.js";
import type * as Contract from "../contract.d.ts";
import { Instance } from "../gen/linux.gen.js";
import { appInfo, launchPath, launched } from "./linux-files.js";

// Encode the program's path for bare applications. Never collapse two punctuation characters to the same bus name.
function identity(scope?: string): string {
  const id = appInfo().id;
  if (id && /^[A-Za-z_][A-Za-z_0-9]*(\.[A-Za-z_][A-Za-z_0-9]*)+$/.test(id))
    return scope === undefined ? id : id + ".x" + toHex(hash("sha256", scope));
  const app = id ?? launchPath();
  return "org.lapis.Instance.x" + instanceDigest(app, scope);
}

function userActionOf(platformData: ReadonlyMap<string, dbus.Variant>): UserAction {
  for (const key of ["activation-token", "desktop-startup-id"]) {
    let v = platformData.get(key);
    while (v?.signature === "v") v = v.get("v");
    if (v?.signature === "s") {
      const token = v.get("s");
      if (token) return { activationToken: token };
    }
  }
  return {};
}

export async function singleInstance(opts: { args?: readonly string[]; scope?: string } = {}): Promise<Lease | null> {
  const name = identity(opts.scope);
  const path = "/" + name.split(".").join("/");
  try {
    let closed = false;
    let closing: Promise<void> | undefined;
    let live: { readonly exports: readonly Disposable[]; readonly name: dbus.BusName } | null = null;

    function restart(): void {
      void republish(name, async () => {
        if (await own(true)) return;
        console.error(`${name}: another process became the primary instance while the session bus was away`);
      }, () => closed);
    }

    /** False: another process has the name. */
    async function own(retry: boolean): Promise<boolean> {
      const bus = await sessionBus();
      let lost = false;
      const exported: dbus.Exported<Record<string, never>, Record<string, never>>[] = [];
      const dispose = () => { for (const e of exported) e[Symbol.dispose](); };
      try {
        // Publish before RequestName: a second process can call as soon as the daemon grants ownership.
        exported.push(
          bus.export(path, "org.freedesktop.Application", {
            methods: {
              Activate: { arguments: ["a{sv}"], return: "", call(data) { launched([], "/", userActionOf(data)); } },
              Open: { arguments: ["as", "a{sv}"], return: "", call(uris, data) { launched(uris, "/", userActionOf(data)); } },
              ActivateAction: {
                arguments: ["s", "av", "a{sv}"], return: "",
                call() { throw new dbus.DBusError("org.freedesktop.DBus.Error.NotSupported", "No application actions"); },
              },
            },
          }),
          bus.export(path, "org.lapis.Instance", {
            methods: {
              Forward: { arguments: ["as", "s"], return: "", call(args, dir) { launched(args, dir, {}); } },
            },
          }),
        );
        let active = false;
        void exported[0]!.closed.then(() => {
          if (!active) { lost = true; return; }
          if (closed || live === null) return;
          live = null;
          restart();
        });
        let claimed: dbus.BusName;
        try {
          claimed = await bus.requestName(name);
        } catch (error) {
          if (dbusErrorName(error) === "dev.typelith.Error.NameTaken") {
            dispose();
            return false;
          }
          throw error;
        }
        if (closed) {
          if (!lost && !bus.closed) await claimed.release();
          dispose();
          return true;
        }
        if (lost || bus.closed) {
          dispose();
          if (retry) throw new Error("session bus closed during RequestName");
          restart();
          return true;
        }
        active = true;
        live = { exports: exported, name: claimed };
        return true;
      } catch (error) {
        dispose();
        throw error;
      }
    }

    if (!await own(false)) {
      await new Instance(await sessionBus(), name, path).forward(activationArgs(opts.args), cwd());
      return null;
    }

    const close = (): Promise<void> => closing ??= (async () => {
      closed = true;
      const current = live;
      live = null;
      if (current === null) return; // the bus is away, and the name with it
      try { await current.name.release(); } finally { for (const e of current.exports) e[Symbol.dispose](); }
    })();
    return { close, [Symbol.asyncDispose]: close };
  } catch (error) { throw busError(error); }
}
singleInstance satisfies typeof Contract.singleInstance;
