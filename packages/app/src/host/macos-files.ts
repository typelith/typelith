import { PlatformError } from "@lapisui/capability-types";
import { objcError } from "@lapisui/capability-types/objc";
import { mkdirSync } from "lith:fs";
import { basename, join, resolve } from "lith:path";
import { env, execPath } from "lith:process";
import type * as Contract from "../contract.d.ts";
import * as App from "../gen/macos.gen.js";
import { entryName } from "./linux-map.js";
import { packaging } from "./macos-map.js";

export function bundleIdentifier(): string | null {
  using bundle = App.NSBundle.mainBundle;
  return bundle.bundleIdentifier;
}

export function isBundled(): boolean {
  using bundle = App.NSBundle.mainBundle;
  using url = bundle.bundleURL;
  return url.pathExtension?.toLowerCase() === "app";
}

function searchDirectory(directory: bigint): string {
  using fm = App.NSFileManager.defaultManager;
  try {
    using url = fm.URLForDirectoryInDomainAppropriateForURLCreateError(directory, App.NSUserDomainMask, null, false);
    const path = url?.path ?? null;
    if (path === null) throw new PlatformError("INTERNAL", "missing search path directory");
    return path;
  } catch (error) {
    throw objcError(error);
  }
}

export function cacheDirectory(): string { return searchDirectory(App.NSCachesDirectory); }

export const info: typeof Contract.info = async () => ({
  id: bundleIdentifier(),
  packaging: packaging(isBundled(), env["APP_SANDBOX_CONTAINER_ID"]),
});

function temporaryRoot(): string {
  if (env["TMPDIR"]) return resolve(env["TMPDIR"]);
  using fm = App.NSFileManager.defaultManager;
  using url = fm.temporaryDirectory;
  return resolve(url.path ?? "/tmp");
}

export const dirs: typeof Contract.dirs = async () => {
  const name = entryName(bundleIdentifier() ?? basename(execPath));
  try {
    const data = join(searchDirectory(App.NSApplicationSupportDirectory), name);
    const cache = join(cacheDirectory(), name);
    const temp = join(temporaryRoot(), name);
    for (const path of [data, cache, temp]) mkdirSync(path, { recursive: true, mode: 0o700 });
    return { data, cache, temp };
  } catch (error) {
    throw new PlatformError("INTERNAL", error);
  }
};
