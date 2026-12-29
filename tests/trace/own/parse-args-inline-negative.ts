// A value written inside the short option is not ambiguous, whatever it starts with.
import { parseArgs } from "lith:cli";
const options = { offset: { type: "string", short: "o" }, all: { type: "boolean", short: "a" } } as const;
for (const args of [["-o-1"], ["-ao-1"], ["-o--all"], ["--offset=-1"], ["-o", "-1"], ["--offset", "-1"], ["-o", "-"], ["-o"]]) {
  try {
    const { values, tokens } = parseArgs({ args, options, tokens: true });
    console.log(args.join(" "), JSON.stringify(values), JSON.stringify(tokens));
  } catch (e) { console.log(args.join(" "), e instanceof TypeError); }
}
