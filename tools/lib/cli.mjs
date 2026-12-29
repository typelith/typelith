import { parseArgs } from "node:util";

// Strict long options for commands without positional arguments.
export function options(args, strings, flags = []) {
  return parse(args, strings, flags, false).values;
}

export function parse(args, strings, flags, allowPositionals = true) {
  // Node treats a separate negative number as an ambiguous option. Pass it to
  // the command's numeric validator so it can report the actual constraint.
  const normalized = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") { normalized.push(...args.slice(i)); break; }
    if (arg.startsWith("--") && strings.includes(arg.slice(2)) && /^-\d/.test(args[i + 1])) {
      normalized.push(arg + "=" + args[++i]);
    } else normalized.push(arg);
  }
  return parseArgs({ args: normalized, allowPositionals, options: Object.fromEntries([
    ...strings.map(name => [name, { type: "string" }]),
    ...flags.map(name => [name, { type: "boolean", default: false }]),
  ]) });
}
