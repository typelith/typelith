// Command-local flags. Never consume an unknown command's arguments.

/** A malformed command line: `lith` prints it with "lith --help" and exits 2 (cli.ts). */
export class UsageError extends Error {}

export class Args {
  readonly words: string[] = [];
  private flags = new Map<string, string>();
  private lists = new Map<string, string[]>();
  /** `repeated`: options with a value that may be given more than once. */
  constructor(argv: readonly string[], switches: string[], values: string[], repeated: string[] = []) {
    let literal = false;
    for (let i = 0; i < argv.length; i++) {
      const word = argv[i]!;
      if (literal || !word.startsWith("-")) { this.words.push(word); continue; }
      if (word === "--") { literal = true; continue; }
      const eq = word.indexOf("=");
      const key = eq < 0 ? word : word.slice(0, eq);
      const name = key === "-i" ? "--isolate" : key === "-f" ? "--filter" : key;
      if (this.flags.has(name)) throw new UsageError("Repeated option " + key);
      if (switches.includes(name) && eq < 0) this.flags.set(name, "true");
      else if (values.includes(name)) {
        const value = eq < 0 ? argv[++i] : word.slice(eq + 1);
        if (!value || value.startsWith("--")) throw new UsageError("Expected value for " + key);
        this.flags.set(name, value);
      } else if (repeated.includes(name)) {
        const value = eq < 0 ? argv[++i] : word.slice(eq + 1);
        if (!value || value.startsWith("--")) throw new UsageError("Expected value for " + key);
        this.lists.set(name, [...this.all(name), value]);
      } else throw new UsageError("Unexpected option " + key);
    }
  }
  has(name: string): boolean { return this.flags.has(name); }
  get(name: string): string | undefined { return this.flags.get(name); }
  all(name: string): readonly string[] { return this.lists.get(name) ?? []; }
  number(name: string): number | undefined {
    const value = this.get(name);
    return value === undefined ? undefined : integer(value);
  }
  count(min: number, max = min): void {
    if (this.words.length < min || this.words.length > max) throw new UsageError("Unexpected argument count");
  }
}
export function integer(s: string): number {
  if (!/^\d+$/.test(s) || !Number.isSafeInteger(Number(s))) throw new UsageError("Expected a nonnegative integer");
  return Number(s);
}
