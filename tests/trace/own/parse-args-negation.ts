// With allowNegative an option "no-x" without a value means x: false, declared or not; strict only asks for a declaration.
import { parseArgs } from "lith:cli";
import type { ArgOption } from "lith:cli";

function show(args: string[], options: Record<string, ArgOption>): void {
  for (const strict of [true, false]) {
    try {
      const r = parseArgs({ args, options, strict, allowNegative: true, allowPositionals: true });
      console.log(args.join(" "), strict, JSON.stringify(r.values), r.positionals.join());
    } catch (e) {
      console.log(args.join(" "), strict, e instanceof TypeError);
    }
  }
}
show(["--no-x"], {});
show(["--no-x"], { x: { type: "boolean" } });
show(["--no-x"], { x: { type: "string" } });
show(["--no-x"], { "no-x": { type: "boolean" } });
show(["--no-x"], { "no-x": { type: "boolean" }, x: { type: "boolean" } });
show(["--no-x=1"], { x: { type: "boolean" } });
show(["--no-x", "v"], { "no-x": { type: "string" } });
show(["-n"], { "no-x": { type: "boolean", short: "n" } });
show(["--no-x", "--x", "--no-x"], { x: { type: "boolean", multiple: true } });
show(["--no-x", "--no-y"], { x: { type: "boolean", default: true }, y: { type: "boolean" }, z: { type: "boolean", default: true } });
console.log(JSON.stringify(parseArgs({ args: ["--no-x"], strict: false, options: {} }).values));
