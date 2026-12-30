// The cargo tests: groups of packages and features that test-files.mjs finds in the workspace, one suite each.
import { cargoTests, discoverCargo, filterCargoGroup } from "../test-files.mjs";
import { root } from "./shared.mjs";

let found;
const groups = () => found ??= discoverCargo(root).cargo;

/** The group of a suite, narrowed to the crates that a change concerns; null when none of them is in it. */
export function groupOf(id, crates) {
  const group = groups()[id];
  if (!group) throw Error(`no group of cargo tests is ${id}`);
  return crates ? filterCargoGroup(group, crates) : group;
}
/** Whether a suite has a test of `crates`. */
export const concerns = (id, crates) => groupOf(id, crates) !== null;
/** Every suite that the workspace has. */
export const cargoSuites = () => Object.keys(groups());

const suite = id => ({ crates }) => {
  const group = groupOf(id, crates);
  return group ? cargoTests(root, id, group) : { ok: true, pathSkipped: true, why: "no affected crate" };
};
export const suites = Object.fromEntries(["default", "members", "api-tests", "rt", "loom", "napi-addons", "inspect", "runtime-all", "all"].map(name => ["rust/" + name, suite("rust/" + name)]));
