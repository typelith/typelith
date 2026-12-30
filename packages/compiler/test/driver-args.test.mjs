// command-local flags (driver/commands/args.ts). A malformed command line is a usage error: `lith` exits 2
// with "lith --help" (cli.ts), never 1 like a failed build.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Args, UsageError, integer } from "../src/driver/commands/args.ts";

test("unknown, repeated and valueless options, a bad count and a non-integer are UsageErrors", () => {
  const usage = (f, re) => assert.throws(f, e => e instanceof UsageError && re.test(e.message), String(re));
  usage(() => new Args(["--bogus"], [], []), /Unexpected option --bogus/);
  usage(() => new Args(["--last", "1", "--last", "2"], [], ["--last"]), /Repeated option --last/);
  usage(() => new Args(["--last"], [], ["--last"]), /Expected value for --last/);
  usage(() => new Args(["a", "b"], [], []).count(1), /Unexpected argument count/);
  usage(() => integer("1.5"), /nonnegative integer/);
  const a = new Args(["dump", "--prev", "--last=30s", "--", "--x"], ["--prev"], ["--last"]);
  assert.deepEqual([a.words, a.has("--prev"), a.get("--last")], [["dump", "--x"], true, "30s"]);
});

test("an option that takes a value does not take the next option for it", async () => {
  const { parseArgs } = await import("../src/driver/cli.ts");
  for (const argv of [["build", "m.ts", "-o", "--release"], ["build", "m.ts", "--cache-dir", "-g"]]) assert.throws(() => parseArgs(argv), /needs a value/, argv.join(" "));
  assert.equal(parseArgs(["build", "m.ts", "--features", "-sve"]).flags.get("--features"), "-sve");
  assert.deepEqual(parseArgs(["build", "m.ts", "--lib", "a.a", "--lib=b.a"]).libs, ["a.a", "b.a"], "one for each native module");
  assert.equal(parseArgs(["build", "m.ts", "--cache-dir=-x"]).flags.get("--cache-dir"), "-x");
});
