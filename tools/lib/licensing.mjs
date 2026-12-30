// The table of LICENSING.md: which license the files of a directory have.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const EVERYTHING_ELSE = "Everything not named here";

/** { id, text } for the directory `dir` of the repository, such as packages/image: the SPDX id and the bytes of the license. */
export function licenseOf(root, dir) {
  const rows = readFileSync(join(root, "LICENSING.md"), "utf8").split("\n").filter(line => line.startsWith("| ")).slice(2).map(line => {
    const [files, license] = line.split("|").slice(1, 3).map(cell => cell.trim());
    return { files, paths: [...files.matchAll(/`([^`]+)`/g)].map(m => m[1]), license };
  });
  const inside = rows.filter(row => row.paths.some(path => path.startsWith(dir + "/")));
  if (inside.length) throw Error(`LICENSING.md names files inside of ${dir}: ${inside.map(row => row.files).join("; ")}`);
  const found = rows.filter(row => row.paths.some(path => path === dir || dir.startsWith(path + "/")));
  const [row, ...more] = found.length ? found : rows.filter(row => row.files === EVERYTHING_ELSE);
  const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(row?.license ?? "");
  if (!link || more.length) throw Error(`LICENSING.md does not name one license for ${dir}`);
  return { id: link[1], text: readFileSync(join(root, link[2])) };
}
