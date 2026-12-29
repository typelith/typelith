#!/usr/bin/env node
// `lith bindgen dbus` over several introspection files (it takes one): the <interface> blocks of every input are
// concatenated into one <node> (comments and <doc:doc> blocks are dropped), then handed to `lith bindgen dbus`. An interface
// several captures declare (the org.freedesktop.DBus.* standard ones) must be the same in each: bindgen checks it.
//
//   node tools/platform-env/linux-bindgen.mjs <package dir> --module <name> --roots <A,B,…> [--members-file <file>] [--no-batch] [--export-decls] <description.xml>…
//   → <package dir>/src/gen/linux.gen.ts, linux.dbus.gen.ts, and its row in <package dir>/lith-native.json
//
// A description is what `busctl --xml-interface introspect <service> <path>` says of the real service, or written by hand from the
// public documentation with the members we use; never a copy of the file a project ships (gate dbus-descriptions).
// The merged file is a temporary, kept when bindgen fails: its messages give lines of that file, where a comment names the capture each interface came from.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { mergeNative } from "./merge-native.mjs";
import { nativeLith } from "../lib/native-lith.mjs";

const args = process.argv.slice(2);
const pkg = args.shift();
let module, roots;
const rest = [];
const files = [];
while (args.length > 0) {
  const a = args.shift();
  if (a === "--module") module = args.shift();
  else if (a === "--roots") roots = args.shift();
  else if (a === "--members-file") rest.push(a, resolve(args.shift()));
  else if (a === "--no-batch" || a === "--export-decls") rest.push(a);
  else files.push(a);
}
if (pkg === undefined || module === undefined || roots === undefined || files.length === 0) {
  console.error("usage: linux-bindgen.mjs <package dir> --module <name> --roots <A,B,…> [--members-file <file>] [--no-batch] [--export-decls] <description.xml>…");
  process.exit(2);
}
const blocks = [];
for (const f of files) {
  for (const m of readFileSync(f, "utf8").matchAll(/<interface name="[^"]+">[\s\S]*?<\/interface>/g)) {
    // documentation (XML comments, <doc:doc> blocks) is not part of the interface and some shipped files are not well formed there
    blocks.push(`<!-- ${basename(f).replaceAll("--", "- -")} -->\n` + m[0].replace(/<!--[\s\S]*?-->/g, "").replace(/<doc:doc>[\s\S]*?<\/doc:doc>/g, ""));
  }
}
const tmp = mkdtempSync(join(tmpdir(), "linux-bindgen-"));
const merged = join(tmp, "merged.xml");
writeFileSync(merged, `<node>\n${blocks.join("\n")}\n</node>\n`);
const r = spawnSync(nativeLith(), ["bindgen", "dbus", merged, "--module", module, "--roots", roots, ...rest, "-o", join(resolve(pkg), "src/gen"), "--name", "linux.gen.ts"], { stdio: "inherit" });
process.exitCode = r.status ?? 1;
if (r.status === 0) {
  mergeNative(pkg, join(pkg, "src/gen"));
  rmSync(tmp, { recursive: true, force: true });
}
