import { lstatSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter } from "node:path";
import templates from "../../../compiler/src/driver/commands/templates.json" with { type: "json" };
import { cacheIO } from "./cache.mjs";
import { suiteIO } from "./suite.mjs";
import { toolchainIO } from "./toolchain.mjs";

export const commandIO = {
  suite: suiteIO, manager: toolchainIO, cache: cacheIO, delimiter, homedir,
  templates: () => templates,
  lstat: path => lstatSync(path, { throwIfNoEntry: false }),
  create: (path, text) => writeFileSync(path, text, { flag: "wx" }),
};
