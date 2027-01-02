// Shared driver for packages/*/bindgen/linux/gen*.sh: merges the package's D-Bus XML descriptions into one file, the
// <interface> elements of each (as captured by `busctl --xml-interface introspect`, or written from the public documentation)
// concatenated into one <node> (comments and <doc:doc> blocks are dropped), then handed to `lith bindgen dbus`. An interface
// several captures declare (the org.freedesktop.DBus.* standard ones) must be the same in each: bindgen checks it.
//
//   node tools/platform-env/linux-bindgen.mjs <package dir> --roots <A,B,…> [--members <Class=m,…>] [--members-file <file>] [--timeouts] <description.xml>…
//   → <package dir>/src/gen/linux.gen.ts
//
// A description is what `busctl --xml-interface introspect <service> <path>` says of the real service, or written by hand from the
// public documentation with the members we use; never a copy of the file a project ships (gate dbus-descriptions).
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { nativeLith } from "../lib/native-lith.mjs";

const args = process.argv.slice(2);
const pkg = args.shift();
let roots;
const rest = [];
const files = [];
while (args.length > 0) {
  const a = args.shift();
  if (a === "--roots") roots = args.shift();
  else if (a === "--members") rest.push(a, args.shift());
  else if (a === "--members-file") rest.push(a, resolve(args.shift()));
  else if (a === "--timeouts") rest.push(a);
  else files.push(a);
}
if (pkg === undefined || roots === undefined || files.length === 0) {
  console.error("usage: linux-bindgen.mjs <package dir> --roots <A,B,…> [--members <Class=m,…>] [--members-file <file>] [--timeouts] <description.xml>…");
  process.exit(2);
}
const blocks = [];
for (const f of files) {
  const text = readFileSync(f, "utf8").replace(/<!--[\s\S]*?-->/g, "").replace(/<doc:doc\b[\s\S]*?<\/doc:doc>/g, "");
  const found = [...text.matchAll(/<interface\b[\s\S]*?<\/interface>/g)].map(m => m[0]);
  if (found.length === 0) { console.error(`linux-bindgen: no <interface> in ${f}`); process.exit(2); }
  for (const block of found) blocks.push(`<!-- ${basename(f)} -->\n${block}`);
}
const tmp = mkdtempSync(join(tmpdir(), "linux-bindgen-"));
const merged = join(tmp, "merged.xml");
writeFileSync(merged, `<node>\n${blocks.join("\n")}\n</node>\n`);
const r = spawnSync(nativeLith(), ["bindgen", "dbus", merged, "--roots", roots, ...rest, "-o", join(resolve(pkg), "src/gen"), "--name", "linux.gen.ts"], { stdio: "inherit" });
process.exitCode = r.status ?? 1;
if (r.status === 0) {
  rmSync(tmp, { recursive: true, force: true });
}
