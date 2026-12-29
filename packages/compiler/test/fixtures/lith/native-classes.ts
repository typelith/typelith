// Native classes of lith:internal:system and errors of native entries: lith-core allocates FileStat / DirectoryEntry by finding the native type row under the
// lith-macros qualified name `lith:internal:system.<Class>`, fields are read at the manifest offsets; when a native entry fails it throws std's Error (lith-core builds it through
// the `@reflect` global `Error.fromNative`), not a `{ name, message }` table.
import { readdirSync, statSync } from "lith:fs";

const root = statSync("/")!;
console.log(root.isDirectory(), root.isFile(), root.size >= 0, typeof root.mtimeMs);
const entries = readdirSync("/", { withFileTypes: true });
console.log(entries.length > 0, entries.some((e) => e.isDirectory()));
try {
  statSync("/no/such/lith/path");
  console.log("no throw");
} catch (e) {
  console.log(e instanceof Error, (e as Error).name, (e as Error).message);
}
console.log(statSync("/no/such/lith/path", { throwIfNoEntry: false }));
