// WPT accname, name computation only, on the Lapis testing host. Needs the built packages.
//   node tests/ext/wpt-accname/run.mjs              every check that maps to Lapis elements
//   node tests/ext/wpt-accname/run.mjs --sabotage   every text, label, alt and value gets an "X": each passing check with a
//                                                   non-empty expectation has to fail now
// Expectations are upstream's data-expectedlabel / ATTAcomm "name is" values. The number of checks is counted from the
// file's text and has to equal what the parser finds. What Lapis cannot express is skipped with a reason, never passed.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fetchSource, root } from "../../../tools/ext-source/fetch.mjs";
import { View, Text, Image, Input, TextArea, Link, a11y } from "../../../packages/lapis/dist/index.js";
import { renderTest } from "../../../packages/lapis/dist/testing.js";
import { ARIA_ROLES } from "../../../packages/lapis/dist/a11y/aria.js";

const sabotage = process.argv.includes("--sabotage");
const VOID = new Set("area base br col embed hr img input link meta source track wbr".split(" "));
const RAW = new Set(["script", "style"]);
const METADATA = new Set("base link meta script style title".split(" "));
const INLINE = new Set("span a em strong code abbr dfn kbd br b i".split(" "));
/** Elements with a meaning of their own that no Lapis element has. */
const FOREIGN = new Set("label select option optgroup table caption thead tbody tfoot tr td th fieldset legend figure figcaption svg circle math iframe template slot dialog details summary picture".split(" "));
const IMPLICIT = { h1: "heading", h2: "heading", h3: "heading", h4: "heading", h5: "heading", h6: "heading", li: "listitem", ul: "list", ol: "list", nav: "navigation", button: "button", main: "main", article: "article" };

const decode = s => s.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (all, e) => {
  if (e[0] === "#") return String.fromCodePoint(Number(e[1] === "x" ? "0" + e.slice(1) : e.slice(1)));
  const named = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'", nbsp: "\u00a0" }[e];
  if (named === undefined) throw Error("unknown entity " + all);
  return named;
});

/** The subset of HTML these files are written in. Comments are dropped. */
export function parse(html) {
  const top = { tag: "#top", attrs: {}, children: [], parent: null };
  let node = top;
  const token = /<!--[\s\S]*?-->|<![^>]*>|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:\s+[^\s"'<>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>`]+))?)*)\s*\/?>|[^<]+|</g;
  let m;
  while ((m = token.exec(html))) {
    if (m[2]) {
      const tag = m[2].toLowerCase(), attrs = {};
      for (const a of m[3].matchAll(/([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`]+)))?/g)) {
        attrs[a[1].toLowerCase()] ??= decode(a[2] ?? a[3] ?? a[4] ?? "");
      }
      // A block closes an open paragraph, a list item closes the one before it.
      if (node.tag === "p" && !INLINE.has(tag) && !["img", "input"].includes(tag)) node = node.parent;
      if (tag === "li" && node.tag === "li") node = node.parent;
      const child = { tag, attrs, children: [], parent: node };
      node.children.push(child);
      if (RAW.has(tag)) {
        const end = html.indexOf("</" + tag, token.lastIndex);
        child.children.push(html.slice(token.lastIndex, end));
        token.lastIndex = html.indexOf(">", end) + 1;
      } else if (!VOID.has(tag)) node = child;
    } else if (m[1]) {
      let at = node;
      while (at !== top && at.tag !== m[1].toLowerCase()) at = at.parent;
      if (at !== top) node = at.parent;
    } else if (!m[0].startsWith("<!")) node.children.push(decode(m[0]));
  }
  return top;
}

const walk = (n, out = []) => { out.push(n); for (const c of n.children) if (typeof c !== "string") walk(c, out); return out; };
const ids = s => (s ?? "").split(/[\t\n\f\r ]+/).filter(Boolean);

/** Why the name of `target` cannot be asked of Lapis, or undefined. Looks at everything the name can come from. */
function unsupported(target, all, styled) {
  const byId = new Map(all.filter(n => n.attrs.id).map(n => [n.attrs.id, n]));
  const involved = new Set();
  const add = n => {
    for (const x of walk(n)) {
      if (involved.has(x)) continue;
      involved.add(x);
      for (const id of ids(x.attrs["aria-labelledby"])) if (byId.has(id)) add(byId.get(id));
    }
  };
  add(target);
  for (const n of [...involved]) for (let p = n.parent; p; p = p.parent) if (FOREIGN.has(p.tag)) return "<" + p.tag + "> element";
  for (const n of involved) {
    if (FOREIGN.has(n.tag)) return "<" + n.tag + "> element";
    if (n.tag.includes("-")) return "custom element";
    if (n.attrs.role !== undefined && !ARIA_ROLES.includes(n.attrs.role)) return "a role the types refuse";
    if (n.tag === "li" && !("aria-label" in n.attrs || "aria-labelledby" in n.attrs)) return "list marker (no CSS ::marker in Lapis)";
    if ("title" in n.attrs) return "title attribute";
    if ("aria-owns" in n.attrs) return "aria-owns";
    if ("aria-labeledby" in n.attrs) return "aria-labeledby spelling";
    if (n.attrs.style !== undefined && !/^\s*display:\s*none;?\s*$/.test(n.attrs.style)) return "inline style";
    if (ids(n.attrs.class).some(c => styled.classes.has(c)) || styled.ids.has(n.attrs.id) || styled.tags.has(n.tag)) return "stylesheet rule";
    if (n.tag === "input" && !["text", "password", "search", "email", "number"].includes((n.attrs.type ?? "text").toLowerCase())) return "input type " + n.attrs.type;
    if (n.attrs.id && all.some(l => l.tag === "label" && l.attrs.for === n.attrs.id)) return "<label for>";
  }
}

function build(node, inText, mutate) {
  if (typeof node === "string") return mutate(node);
  if (METADATA.has(node.tag)) return null;
  if (node.tag === "br") return "\n";
  const at = node.attrs, o = {};
  const role = at.role ?? IMPLICIT[node.tag];
  if (role !== undefined && node.tag !== "a") o.role = role;
  if (at.role !== undefined && node.tag === "a") o.role = at.role;
  if (at["aria-label"] !== undefined) o.label = mutate(at["aria-label"]);
  if (at["aria-labelledby"] !== undefined) o.labelledBy = at["aria-labelledby"];
  if (at["aria-hidden"] === "true") o.hidden = true;
  if (at["aria-valuenow"] !== undefined) o.valueNow = Number(at["aria-valuenow"]);
  if (at["aria-valuetext"] !== undefined) o.valueText = mutate(at["aria-valuetext"]);
  const props = { id: at.id ?? "lith-n" + node.key };
  if (Object.keys(o).length) props.use = [a11y(o)];
  if ("hidden" in at || at.style !== undefined && /display:\s*none/.test(at.style)) props.style = { display: "none" };
  if (node.tag === "img") return Image({ ...props, src: at.src ?? "x.png", ...(at.alt !== undefined && { alt: mutate(at.alt) }) });
  if (node.tag === "input") return Input({ ...props, type: (at.type ?? "text").toLowerCase(), ...(at.value !== undefined && { value: mutate(at.value) }), ...(at.placeholder !== undefined && { placeholder: at.placeholder }) });
  const textual = walk(node).slice(1).every(n => INLINE.has(n.tag));
  if (node.tag === "textarea") return TextArea({ ...props, value: mutate(node.children.join("")) });
  const link = node.tag === "a" && at.href !== undefined;
  const asText = !link && (inText || textual && INLINE.has(node.tag) || textual && (o.role !== undefined || !Object.keys(o).length && node.tag !== "div"));
  const children = node.children.map(c => build(c, inText || asText || link && textual, mutate)).filter(c => c !== null);
  if (link) return Link({ ...props, href: at.href || "#", children });
  return (asText ? Text : View)({ ...props, children });
}

function checksOf(name, html) {
  const bare = html.replace(/<!--[\s\S]*?-->/g, "");
  const all = walk(parse(html));
  all.forEach((n, i) => { n.key = String(i); });
  // <body> is optional in HTML: without the tag, everything that is not metadata is the body.
  const body = all.find(n => n.tag === "body") ?? all[0];
  if (name.includes("/manual/")) {
    const start = bare.indexOf("{", bare.indexOf("new ATTAcomm("));
    const spec = JSON.parse(bare.slice(start, bare.indexOf("</script>", start)).replace(/\)\s*;\s*$/, "").trim().replace(/\)\s*;?$/, ""));
    const checks = [];
    for (const step of spec.steps) {
      const want = step.test?.ATK?.find(a => a[0] === "property" && a[1] === "name" && a[2] === "is");
      if (want) checks.push({ node: all.find(n => n.attrs.id === step.element), want: want[3], title: step.title });
    }
    const count = (bare.match(/"ATK"\s*:\s*\[(?:(?!\]\s*,\s*"[A-Z])[\s\S])*?"name",\s*"is"/g) ?? []).length;
    return { all, body, checks, count };
  }
  const checks = all.filter(n => "data-expectedlabel" in n.attrs).map(n => ({ node: n, want: n.attrs["data-expectedlabel"], title: n.attrs["data-testname"] ?? "" }));
  return { all, body, checks, count: (bare.match(/data-expectedlabel\s*=/g) ?? []).length };
}

const { dir, source } = fetchSource("wpt-accname");
const rows = [], skipped = {};
let total = 0;
for (const { name } of source.files) {
  const { all, body, checks, count } = checksOf(name, readFileSync(join(dir, name), "utf8"));
  if (checks.length !== count) throw Error(`${name}: the text has ${count} checks, the parser found ${checks.length}`);
  total += count;
  const css = all.filter(n => n.tag === "style").map(n => n.children.join("")).join("").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\{[^}]*\}/g, "{}");
  const styled = { classes: new Set([...css.matchAll(/\.([a-zA-Z][\w-]*)/g)].map(m => m[1])), ids: new Set([...css.matchAll(/#([a-zA-Z][\w-]*)/g)].map(m => m[1])),
    tags: new Set([...css.matchAll(/(?:^|[}{,\s>+~])([a-z][a-z0-9]*)(?=[\s:,{[.#])/g)].map(m => m[1])) };
  const scripted = all.some(n => n.tag === "script" && !n.attrs.src && !/ATTAcomm|AriaUtils\.verify/.test(n.children.join("")));
  const run = [];
  for (const c of checks) {
    const why = c.want === "SPEC_AMBIGUOUS_LOG_VALUE" ? "upstream states no expectation (SPEC_AMBIGUOUS_LOG_VALUE)"
      : scripted ? "page builds or changes elements by script" : c.node ? unsupported(c.node, all, styled) : "no element with that id";
    if (why) skipped[why] = (skipped[why] ?? 0) + 1;
    else run.push(c);
  }
  if (!run.length) continue;
  const mutate = sabotage ? s => (s.trim() ? s + "X" : s) : s => s;
  let t, problem;
  try { t = renderTest(() => View({ children: body.children.map(c => build(c, false, mutate)).filter(c => c !== null) })); } catch (e) { problem = String(e.message ?? e); }
  for (const [i, c] of run.entries()) {
    const row = { file: name, k: i + 1, title: c.title, want: c.want };
    if (problem) row.error = "build: " + problem;
    else try {
      const id = c.node.attrs.id ?? "lith-n" + c.node.key;
      const host = t.window.root.host.nodes.find(n => n?.attributes?.get("id") === id);
      if (!host) throw Error("the element was not built");
      row.got = t.find(host.kind, { id }).a11y.name;
    } catch (e) { row.error = String(e.message ?? e); }
    row.ok = row.error === undefined && row.got === row.want;
    rows.push(row);
  }
  t?.dispose();
}

const skippedCount = Object.values(skipped).reduce((a, b) => a + b, 0);
if (total !== rows.length + skippedCount) throw Error(`accounting: ${total} != ${rows.length} + ${skippedCount}`);
const empty = rows.filter(r => r.want === "");
const named = rows.filter(r => r.want !== "");
// Under --sabotage a passing check with a non-empty expectation is one the comparison cannot see.
const bad = sabotage ? named.filter(r => r.ok) : rows.filter(r => !r.ok);
for (const r of bad) console.log((sabotage ? "green" : "not ok"), r.file, "#" + r.k, JSON.stringify(r.title), "want", JSON.stringify(r.want), r.error ?? "got " + JSON.stringify(r.got));
const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
const report = { commit, sabotage, accounting: { source: total, converted: rows.length, skipped }, ran: rows.length,
  emptyExpectation: empty.length, emptyPassed: empty.filter(r => r.ok).length, namedRan: named.length, namedPassed: named.filter(r => r.ok).length, rows };
const logs = join(root, "out/ext-source/wpt-accname");
mkdirSync(logs, { recursive: true });
writeFileSync(join(logs, `wpt-accname-${sabotage ? "sabotage" : "report"}-${commit.slice(0, 9)}.json`), JSON.stringify(report, null, 1));
console.log(JSON.stringify({ ...report, rows: undefined }));
console.log("checks", rows.length);
if (bad.length || !rows.length) process.exitCode = 1;
