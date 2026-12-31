// docs/toolchain/environment.md names what the product reads from the environment: the same variables, and the same words of those that hold a list.
import { VARIABLES } from "../../packages/compiler/src/driver/environment.ts";

export const PAGE = "docs/toolchain/environment.md";
/** Sources of what a user gets. The Node host and the os-tester are for tests. */
export const isProduct = file => /^(?:packages\/[^/]+\/(?:src|bin)|crates\/[^/]+\/(?:src|native))\/.*\.(?:ts|mjs|rs|m)$/.test(file) &&
  !/^packages\/(?:host-node|os-tester)\//.test(file);
const TABLE = "packages/compiler/src/driver/environment.ts";
/** The driver does not know the packages. */
const OF_A_PACKAGE = ["LAPIS_AV_LIB"];
const NOT_A_USERS = new Set([
  "LITH_NAPI_SYM_ANCHOR", // a symbol
  "LITH_BENCH_METRICS", // `lith bench` asks the program it started
  "LITH_UI_TEST_INPUT", "LITH_UI_TEST_WHEEL", "LITH_UI_TEST_WHEEL_MS", // the feature test-probes
  "LITH_UI_TEST_REQUIRE_GPU", "LITH_TEST_RESERVED_PAGES_CHILD", // in tests beside what they test
]);

/** `sources`: file and text, Rust without its tests. */
export function environmentIssues(page, sources, table = [...VARIABLES, ...OF_A_PACKAGE]) {
  const issues = [], read = new Map(), documented = new Set(), words = new Map();
  const differ = (what, a, b) => { for (const name of a) if (!b.has(name)) issues.push(`${PAGE}: ${what(name)}`); };
  for (const [file, text] of sources) {
    const names = file === TABLE ? /\bget\("(\w+)"\)/g : file.endsWith(".m") ? /getenv\("(\w+)"\)/g : /["']((?:LITH|LAPIS)_[A-Z0-9_]+)["']|\benv\.((?:LITH|LAPIS)_[A-Z0-9_]+)/g;
    for (const [, quoted, member] of text.matchAll(names)) {
      const name = quoted ?? member;
      // The end of a name that ends so is an architecture
      for (const whole of name.endsWith("_") ? table.filter(n => n.startsWith(name)) : [name]) if (!NOT_A_USERS.has(whole)) read.set(whole, file);
    }
    for (const [, name, list] of text.matchAll(/Words::read\("(\w+)", &\[([^\]]*)\]/g)) words.set(name, new Set([...list.matchAll(/"([^"]+)"/g)].map(m => m[1])));
  }
  let list;
  for (const line of page.split("\n")) {
    if (line.startsWith("#")) list = words.get(/`(\w+)`/.exec(line)?.[1]) && { name: /`(\w+)`/.exec(line)[1], said: new Set() };
    if (list) words.set(list.name + " on the page", list.said);
    for (const [, text] of (/^\| (`[^|]*) \|/.exec(line)?.[1] ?? "").matchAll(/`([^`]+)`/g))
      if (list) list.said.add(text.replace(/=.*/, "="));
      else documented.add(text.replace(/=.*/, ""));
  }
  const known = new Set(table);
  differ(name => `${name} is not on the page, but ${read.get(name)} reads it`, read.keys(), documented);
  differ(name => `nothing reads ${name}`, documented, read);
  differ(name => `VARIABLES (${TABLE}) lacks ${name}`, documented, known);
  differ(name => `${name} of VARIABLES (${TABLE}) is not on the page`, known, documented);
  for (const [name, taken] of words) {
    const said = words.get(name + " on the page");
    if (said) { differ(word => `the word ${word} of ${name} is missing`, taken, said); differ(word => `${name} does not know the word ${word}`, said, taken); }
    else if (!name.endsWith(" on the page")) issues.push(`${PAGE}: no table with the words of ${name}`);
  }
  return issues;
}
