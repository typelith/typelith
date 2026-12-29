// Rebuilds the android bindgen fixtures (needs a JDK; the outputs are checked in, the tests do not need one):
//   node tests/bindgen/android/build-fixtures.mjs
// writes the Kotlin-shaped sources from km.mjs into src/, compiles src/ with `javac --release 8` (com.example.* with
// -parameters) and packs
//   sdk.jar        android.os.* + the annotation / Kotlin stand-ins (deflate entries)
//   sensors.aar    an AAR (stored entries) whose classes.jar (deflate) holds com.example.sensors.*
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { kotlinSources } from "./km.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, "src");
for (const [path, text] of Object.entries(kotlinSources())) writeFileSync(join(SRC, path), text);
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
const tmp = mkdtempSync(join(tmpdir(), "lith-bindgen-android-"));
const classes = join(tmp, "classes");
mkdirSync(classes);
// android.jar has no parameter names (p0, p1, …); the app library is built with -parameters (MethodParameters)
const sources = walk(SRC).filter((f) => f.endsWith(".java")).sort();
const app = (f) => relative(SRC, f).startsWith("com/");
execFileSync("javac", ["--release", "8", "-nowarn", "-d", classes, ...sources.filter((f) => !app(f))], { stdio: "inherit" });
execFileSync("javac", ["--release", "8", "-nowarn", "-parameters", "-cp", classes, "-d", classes, ...sources.filter(app)], { stdio: "inherit" });
const zip = (out, cwd, files, stored) => {
  rmSync(out, { force: true });
  execFileSync("zip", ["-q", "-X", "-D", stored ? "-0" : "-9", out, ...files], { cwd });
};
const rel = (prefix) => walk(classes).map((f) => relative(classes, f)).filter((f) => prefix.some((p) => f.startsWith(p))).sort();
zip(join(HERE, "sdk.jar"), classes, rel(["android/", "androidx/", "kotlin/"]), false);
const aar = join(tmp, "aar");
mkdirSync(aar);
zip(join(aar, "classes.jar"), classes, rel(["com/"]), false);
writeFileSync(join(aar, "AndroidManifest.xml"), '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.example.sensors"/>\n');
zip(join(HERE, "sensors.aar"), aar, ["AndroidManifest.xml", "classes.jar"], true);
rmSync(tmp, { recursive: true, force: true });
console.log("wrote sdk.jar, sensors.aar");
