// Pinned upstream inputs of tests/ext/<source>/source.json. Only curl and tar run here, never an upstream script.
//   { "license": "MIT", "code": false, "files": [{ "name": "a.txt", "url": "https://…", "sha256": "…" }] }
// "archive": true unpacks a .tar.gz into a directory called `name` ("paths" limits what is unpacked).
// "code": true says that upstream programs, not only data, are compiled and run.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const root = resolve(import.meta.dirname, "../..");
const cache = process.env.LITH_EXT_CACHE ?? join(root, "tests/ext/.vendor");
const sha = file => createHash("sha256").update(readFileSync(file)).digest("hex");

export function fetchSource(name) {
  const source = JSON.parse(readFileSync(join(root, "tests/ext", name, "source.json"), "utf8"));
  const blobs = join(cache, "blobs"), base = join(cache, name);
  mkdirSync(blobs, { recursive: true });
  // The directory is keyed by the pinned inputs, so a new pin never sees the files of an older one.
  const dir = join(base, createHash("sha256").update(JSON.stringify(source.files)).digest("hex").slice(0, 16));
  if (existsSync(dir)) return { source, dir };
  mkdirSync(base, { recursive: true });
  const stage = mkdtempSync(join(base, "stage-"));
  try {
    for (const f of source.files) {
      if (!/^[0-9a-f]{64}$/.test(f.sha256)) throw Error(`${name}/${f.name}: no sha256`);
      const blob = join(blobs, f.sha256);
      if (!existsSync(blob)) {
        const fresh = join(stage, ".download");
        execFileSync("curl", ["-fsSL", "--proto", "=https", "--retry", "3", "--max-time", "600", "-o", fresh, f.url], { stdio: "inherit" });
        const got = sha(fresh);
        if (got !== f.sha256) throw Error(`${name}/${f.name}: sha256 is ${got}, pinned ${f.sha256}`);
        renameSync(fresh, blob);
      } else if (sha(blob) !== f.sha256) throw Error(`damaged cache file ${blob}`);
      const to = join(stage, f.name);
      mkdirSync(f.archive ? to : dirname(to), { recursive: true });
      if (f.archive) execFileSync("tar", ["-xzf", blob, "--strip-components=1", "--no-same-owner", "-C", to, ...(f.paths ? ["--wildcards", ...f.paths] : [])]);
      else execFileSync("cp", [blob, to]);
    }
    renameSync(stage, dir);
  } finally { rmSync(stage, { recursive: true, force: true }); }
  return { source, dir };
}
