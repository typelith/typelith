import { existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { runSuite } from "../../../compiler/src/host/commands/suite.ts";
export { benchStats } from "../../../compiler/src/host/commands/suite.ts";

export const suiteIO = {
  existsSync, writeFileSync, dirname, basename, join, relative, resolve, sep,
  isDirectory: path => statSync(path).isDirectory(),
  children: path => readdirSync(path, { withFileTypes: true }).filter(e => !e.isSymbolicLink()).map(e => e.name),
};

export function suite(host, command, argv, compile) {
  return runSuite(suiteIO, host, command, argv, compile);
}
