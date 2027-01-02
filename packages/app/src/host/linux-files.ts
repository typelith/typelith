// Linux app info, directories, reveal-in-file-manager and the cold-start arguments. Deep links and opened
// files reach a Linux program as its command line (the .desktop file's %u / %F); those of a later launch while the
// program runs come through the single instance (linux-instance.ts), so only a program that acquired it gets them.
import type * as Contract from "../contract.d.ts";
import { PlatformError, type Source } from "@lapisui/capability-types";
import { existsSync, mkdirSync } from "lith:fs";
import { homedir } from "lith:os";
import { join, resolve } from "lith:path";
import { env, execPath } from "lith:process";
import { sessionBus } from "@typelith/bindgen-dbus/bus";
import { busError } from "@typelith/bindgen-dbus/errors";
import { programName, sandboxId } from "@typelith/bindgen-dbus/service";
import { FileManager1 } from "../gen/linux.gen.js";
import { entryName, fileUri, oldEntryName } from "./linux-map.js";
import { deepLinks as links, openItems as items } from "./launches.js";

/** The AppImage this program is in, or null. A program that one starts inherits the variables, but is not under its mount. */
function appImage(): string | null {
  const image = env["APPIMAGE"], mount = env["APPDIR"];
  return image && mount && execPath.startsWith(mount + "/") ? image : null;
}

/** What starts this program again. An AppImage is mounted somewhere else at every start. */
export const launchPath = (): string => appImage() ?? execPath;

export function appInfo(): Contract.AppInfo {
  const id = sandboxId();
  if (id !== null) return { id, packaging: "sandbox" };
  if (appImage() !== null) return { id: null, packaging: "bundle" };
  return { id: null, packaging: "bare" };
}

export async function info(): Promise<Contract.AppInfo> {
  return appInfo();
}
info satisfies typeof Contract.info;

/** The application's name for per-application directories and the autostart entry: its id, else the executable's name. */
export function appName(): string {
  return entryName(rawName());
}

/** What earlier versions named it, or null when that is the same. */
export function oldAppName(): string | null {
  const old = oldEntryName(rawName());
  return old === appName() ? null : old;
}

const rawName = (): string => appInfo().id ?? programName();

export async function dirs(): Promise<Contract.AppDirs> {
  const home = homedir();
  const name = appName();
  const make = (path: string) => { mkdirSync(path, { recursive: true }); return path; };
  const cache = make(join(env["XDG_CACHE_HOME"] || join(home, ".cache"), name));
  return {
    data: make(join(env["XDG_DATA_HOME"] || join(home, ".local/share"), name)),
    cache,
    // never a name in /tmp: anyone can make that directory first
    temp: make(env["XDG_RUNTIME_DIR"] ? join(env["XDG_RUNTIME_DIR"], name) : join(cache, "tmp")),
  };
}
dirs satisfies typeof Contract.dirs;

export async function revealFile(pathOrFile: string | Source): Promise<void> {
  if (typeof pathOrFile !== "string") throw new PlatformError("UNSUPPORTED_OPTION", "a Source has no path to reveal");
  const path = resolve(pathOrFile);
  if (!existsSync(path)) throw new PlatformError("UNSUPPORTED_OPTION", `no such file: ${path}`);
  try {
    await new FileManager1(await sessionBus(), "org.freedesktop.FileManager1", "/org/freedesktop/FileManager1").showItems([fileUri(path)], "");
  } catch (error) {
    throw busError(error);
  }
}
revealFile satisfies typeof Contract.revealFile;

export { launched } from "./launches.js";
export const deepLinks: typeof Contract.deepLinks = opts => links(opts);
export const openItems: typeof Contract.openItems = opts => items(opts);
