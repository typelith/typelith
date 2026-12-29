// Output validation of the Intl differential: a run is only comparable (and so can only be green) when both engines
// produced a well-formed, complete and identical SET of samples. Anything else is a failed run (run.mjs exits 2), never a pass:
// an empty or truncated output, a category with no samples, an `--only` prefix that matches nothing, duplicate keys, lines that do not
// parse, a `# total` trailer that disagrees with the lines, or Node / lith disagreeing about which samples exist.

/** Every API family gen.ts emits. A new `emit("<api>", …)` must be listed here (an unlisted API in the output fails the run). */
export const KNOWN_APIS = [
  "collator", "collator.numeric", "collator.search", "collator.sort",
  "dtf.canon", "dtf.canonparts", "dtf.era", "dtf.format", "dtf.hourless", "dtf.parts", "dtf.style", "dtf.styleparts", "dtf.zone",
  "list.format", "list.parts",
  "nf.currency", "nf.decimal", "nf.notation", "nf.parts", "nf.percent", "nf.rounding", "nf.sign", "nf.unit",
  "plural.categories", "plural.range", "plural.select",
  "rtf.format", "rtf.parts",
  "seg.containing", "seg.grapheme", "seg.sentence", "seg.word", "seg.word.hangul", "seg.word.nocjk",
];

const LINE = /^(\S+) (\d+) (.*) => (".*")$/s;

/** @returns {{ rows: Map<string, {api: string, n: number, desc: string, res: string}>, problems: string[] }} */
export function parseOutput(text, who) {
  const rows = new Map();
  const problems = [];
  let trailer = null;
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  for (const [i, line] of lines.entries()) {
    const t = /^# total (\d+)$/.exec(line);
    if (t) { trailer = Number(t[1]); continue; }
    const m = LINE.exec(line);
    if (!m) { problems.push(`${who}: line ${i + 1} does not parse: ${JSON.stringify(line.slice(0, 120))}`); continue; }
    try { JSON.parse(m[4]); } catch { problems.push(`${who}: line ${i + 1} has a result that is not a JSON string`); continue; }
    const key = `${m[1]} ${m[2]}`;
    if (rows.has(key)) { problems.push(`${who}: duplicate sample key ${key}`); continue; }
    rows.set(key, { api: m[1], n: Number(m[2]), desc: m[3], res: JSON.parse(m[4]) });
  }
  if (trailer === null) problems.push(`${who}: no "# total <n>" trailer (the output is truncated or not from gen.ts)`);
  else if (trailer !== rows.size) problems.push(`${who}: trailer says ${trailer} samples, ${rows.size} parsed`);
  return { rows, problems };
}

/**
 * Checks the two outputs and returns the problems (empty = comparable).
 * @param {string} only comma-separated API prefixes of the run ("" = every API)
 */
export function validate(nodeText, lithText, only, known = KNOWN_APIS) {
  const N = parseOutput(nodeText, "node");
  const L = parseOutput(lithText, "lith");
  const problems = [...N.problems, ...L.problems];
  if (N.rows.size === 0) problems.push("node produced 0 samples: nothing was compared");
  if (L.rows.size === 0) problems.push("lith produced 0 samples: nothing was compared");
  const prefixes = only === "" ? [] : only.split(",");
  for (const p of prefixes) {
    if (p === "") problems.push("--only has an empty prefix");
    else if (![...N.rows.values()].some((r) => r.api.startsWith(p))) problems.push(`--only ${p}: no sample matches (typo? the run would compare nothing)`);
  }
  // every requested (or, without --only, every known) API must have samples on BOTH sides
  const wanted = prefixes.length === 0 ? known : known.filter((a) => prefixes.some((p) => a.startsWith(p)));
  for (const api of wanted) {
    for (const [who, S] of [["node", N], ["lith", L]]) {
      if (![...S.rows.values()].some((r) => r.api === api)) problems.push(`${who}: API ${api} has 0 samples`);
    }
  }
  for (const [who, S] of [["node", N], ["lith", L]]) {
    const unknown = new Set([...S.rows.values()].map((r) => r.api).filter((a) => !known.includes(a)));
    for (const a of unknown) problems.push(`${who}: API ${a} is not in KNOWN_APIS (tools/intl-dfz/validate.mjs)`);
  }
  const onlyNode = [...N.rows.keys()].filter((k) => !L.rows.has(k));
  const onlyLith = [...L.rows.keys()].filter((k) => !N.rows.has(k));
  if (onlyNode.length) problems.push(`${onlyNode.length} samples exist in node but not in lith, first: ${onlyNode.slice(0, 3).join(", ")}`);
  if (onlyLith.length) problems.push(`${onlyLith.length} samples exist in lith but not in node, first: ${onlyLith.slice(0, 3).join(", ")}`);
  return { N: N.rows, L: L.rows, problems };
}
