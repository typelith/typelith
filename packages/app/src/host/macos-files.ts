import { PlatformError } from "@lapisui/capability-types";
import { mkdirSync } from "lith:fs";
import { basename, join, resolve } from "lith:path";
import { env, execPath } from "lith:process";
import type * as Contract from "../contract.d.ts";
import { entryName } from "./linux-map.js";
import { packaging } from "./macos-map.js";
import { Application } from "./macos-services.js";

export const info: typeof Contract.info = async () => ({
  id: Application.identifier() ?? null,
  packaging: packaging(Application.bundled(), env["APP_SANDBOX_CONTAINER_ID"]),
});

const temporaryRoot = (): string => resolve(env["TMPDIR"] || Application.temporaryDirectory());

export const dirs: typeof Contract.dirs = async () => {
  const name = entryName(Application.identifier() ?? basename(execPath));
  try {
    const data = join(Application.supportDirectory(), name);
    const cache = join(Application.cacheDirectory(), name);
    const temp = join(temporaryRoot(), name);
    for (const path of [data, cache, temp]) mkdirSync(path, { recursive: true, mode: 0o700 });
    return { data, cache, temp };
  } catch (error) {
    throw new PlatformError("INTERNAL", error);
  }
};
