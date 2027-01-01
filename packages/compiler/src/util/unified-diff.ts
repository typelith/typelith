// Applies a unified diff to files that are known to the byte, so that it needs no `patch` on the machine: every line of a hunk has to be where the
// hunk says. There is no search for a better place, because a file that differs is not the one the diff was made for.

/** The changed and new files of `diff` by path. `read` gives the original, with "\n" at the end of every line. */
export function applyDiff(diff: string, read: (path: string) => string): Map<string, string> {
  const lines = diff.split("\n"), files = new Map<string, string>();
  let at = 0;
  const path = (mark: string): string | undefined => {
    const line = lines[at++] ?? "";
    if (line === mark + "/dev/null") return undefined;
    if (!line.startsWith(mark + (mark === "--- " ? "a/" : "b/"))) throw new Error(`the diff has no file after "${mark}" in line ${at}`);
    return line.slice(6);
  };
  while (at < lines.length) {
    if (!lines[at]!.startsWith("--- ")) { at++; continue; }
    const from = path("--- "), to = path("+++ ");
    if (to === undefined || (from !== undefined && from !== to)) throw new Error(`the diff deletes or renames ${from ?? "nothing"}`);
    const old = from === undefined ? [] : read(from).split("\n"), out: string[] = [];
    let done = 0;
    for (;;) {
      const hunk = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(lines[at] ?? "");
      if (hunk === null) break;
      at++;
      let before = Number(hunk[2] ?? 1), after = Number(hunk[3] ?? 1);
      // The number of a hunk without old lines is that of the line before it
      const start = Number(hunk[1]) - (before === 0 ? 0 : 1);
      if (start < done) throw new Error(`${to}: the hunks are out of order`);
      out.push(...old.slice(done, start));
      done = start;
      while (before > 0 || after > 0) {
        const line = lines[at++] ?? "", text = line.slice(1), kind = line[0];
        if (kind !== " " && kind !== "+" && kind !== "-") throw new Error(`${to}: a hunk ends early in line ${at} of the diff`);
        if (kind !== "+") {
          if (old[done] !== text) throw new Error(`${to}:${done + 1} is not the line that the diff changes`);
          done++;
          before--;
        }
        if (kind !== "-") { out.push(text); after--; }
      }
    }
    out.push(...old.slice(done));
    if (from === undefined) out.push("");
    files.set(to, out.join("\n"));
  }
  return files;
}
