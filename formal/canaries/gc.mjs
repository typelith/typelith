// Compile only the model and its proof. Inlining the transition import
// keeps the build directory immutable across the experiments.
import {readFileSync, writeFileSync} from "node:fs";
const read = path => readFileSync("LithFormal/" + path + ".lean", "utf8");
const slot = "extraAt b (instB b read + 1) == extraAt b (instB b i + 1)";
const changes = [
  ["Counts", "checkedSub count 1", "checkedSub count 0"],
  ["Closure", ": Bool := registry", ": Bool := registry && (_pending || (if _target then false else true))"],
  ["Header", "if zero then false else h.in_zct", "h.in_zct"],
  ["Counts", "if weak_enabled table key then 0 else 1", "if table then (if key then 0 else 1) else (if key then 1 else 2)"],
  ["Counts", "if updated = 0", "if _saved = 0"],
  ["Closure", "held_enabled (u == f.reg)", "held_enabled (u == f.reg && decide (roots f.reg))"],
  ["DrcPlan", slot, slot.replace("instB b i", "instB b read")],
  ["DrcPlan", "let guardRow := orderAt b (k - 2)", "let guardRow := orderAt b k"],
  ["FirstStore", " && !rowTouches b fixed listed kind o name (orderAt b (j + 1 + m))", ""],
  ["FirstStore", "blockOf b (j + 1 + m) == blockOf b k && ", ""],
];
for (const [i, [file, from, to]] of changes.entries()) {
  const text = file === "DrcPlan" || file === "FirstStore" ? read("EngineMirCert/" + file) :
    read("EngineGc/" + file).replace("import LithFormal.EngineGc.Transitions", () => read("EngineGc/Transitions"));
  if (text.split(from).length !== 2) throw Error("Non-unique G" + (i + 1) + " mutation");
  const dir = process.argv[2];
  writeFileSync(dir + "/" + file + ".lean", text);
  writeFileSync(dir + "/G" + (i + 1) + ".lean", text.replace(from, to));
}
