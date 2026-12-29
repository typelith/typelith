// One record per poison. Human-readable diagnostics never participate in the protocol.
export function certificates(text) {
  const rows = new Map();
  for (const line of text.trim().split("\n")) {
    const row = JSON.parse(line);
    if (row.kind !== "certificate" || rows.has(row.id)) throw Error("invalid certificate record");
    rows.set(row.id, row);
  }
  return rows;
}

export function rejected(row) {
  return row?.control === true && row.rejected === true && row.exception === null &&
    typeof row.rule === "string" && row.rule.length > 0;
}

if (import.meta.main) {
  const { readFileSync } = await import("node:fs");
  const rows = certificates(readFileSync(process.argv[2], "utf8"));
  for (const id of ["3", "4", "5", "A2", "B1", "B2", "H1", "H2", "H3-admission"]) {
    if (!rejected(rows.get(id))) throw Error("missing certificate rejection " + id);
  }
}
