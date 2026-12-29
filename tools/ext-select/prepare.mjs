import { conformance } from "./conformance.mjs";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { sources, out } from "./sources.mjs";
import { select262 } from "./test262.mjs";

if (process.version !== "v26.12.1") throw Error("Node 26.12.1 required");
const src = sources();
try {
  const strict = conformance(src.cases);
  const multi = [...strict.selected.values()].filter(f => Object.keys(f).length > 1).length;
  if (!multi) throw Error("no strict multi-file cases");
  console.log("strict", strict.selected.size, multi);
  writeFileSync(join(out, "strict.json"), JSON.stringify([...strict.selected]));
  writeFileSync(join(out, "strict-excluded.json"), JSON.stringify(strict.excluded));
  const { selected, negative, excluded } = select262(src.tests);
  if (selected.size < 8500 || !negative.size) throw Error("incomplete selection");
  console.log("test262", selected.size, negative.size, Object.keys(excluded).length);
  for (const [name, data] of Object.entries({ selected: [...selected], negative: [...negative], excluded }))
    writeFileSync(join(out, name + ".json"), JSON.stringify(data));
} finally { src.close(); }
