import { lstatSync, readdirSync, renameSync, rmSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { directories as entries } from "../../../compiler/src/host/commands/cache.ts";
import { tempPathFor } from "../atomic-file.mjs";

export const cacheIO = {
  dirname, join, renameSync, tempPathFor, unlinkSync,
  stat: path => lstatSync(path, { throwIfNoEntry: false }),
  entries: path => readdirSync(path, { withFileTypes: true }),
  remove: path => rmSync(path, { recursive: true }),
};

export const directories = path => entries(cacheIO, path);
