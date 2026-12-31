// Where tests make their directories, by its real path: /var of macOS is a link, and programs, watchers and debuggers name files by
// the real one. A test of a linked path makes its own link, so that it is one everywhere.
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";

export const TEMP = realpathSync(tmpdir());
