// Taffy's generated layout expectations (tests/xml, measured in Chrome), turned into Lapis inline style values.
// This does not test Taffy: it tests our step from a style to Taffy's input (crates/lapis/src/ui/taffy).
//   node tools/ext-source/convert/taffy.mjs <out.txt> [--limit 150] [--sabotage]     (run by tests/ext/taffy/run.sh)
// An attribute this file does not know puts the whole case into `skipped`; nothing is dropped silently.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { fetchSource } from "../fetch.mjs";

const PX = 1, PCT = 2, FIT = 9, MIN = 10, MAX = 11;
// style-fields.json `props`
const P = {
  width: 0, height: 1, left: 2, top: 3, right: 4, bottom: 5, position: 9, "min-width": 10, "max-width": 11, "min-height": 12,
  "max-height": 13, "flex-basis": 14, "flex-grow": 15, "flex-shrink": 16, "padding-top": 17, "padding-right": 18,
  "padding-bottom": 19, "padding-left": 20, "margin-top": 21, "margin-right": 22, "margin-bottom": 23, "margin-left": 24,
  "row-gap": 25, "column-gap": 26, display: 27, "flex-direction": 28, "align-items": 29, "justify-content": 30,
  "align-self": 31, "flex-wrap": 32, "align-content": 33, "overflow-x": 34, "overflow-y": 35,
  "border-top": 93, "border-right": 94, "border-bottom": 95, "border-left": 96,
};
const LENGTH = new Set(["width", "height", "left", "top", "right", "bottom", "min-width", "max-width", "min-height", "max-height",
  "flex-basis", "padding-top", "padding-right", "padding-bottom", "padding-left", "margin-top", "margin-right", "margin-bottom",
  "margin-left", "row-gap", "column-gap", "border-top", "border-right", "border-bottom", "border-left"]);
const SIZE_WORDS = { "fit-content": FIT, "min-content": MIN, "max-content": MAX };
const ENUM = {
  position: { relative: 1, absolute: 2 },
  display: { flex: 1, block: 0, none: 2 },
  "flex-direction": { row: 0, column: 1 },
  "flex-wrap": { nowrap: 0, wrap: 1 },
  "align-items": { stretch: 0, start: 1, "flex-start": 1, center: 2, end: 3, "flex-end": 3, baseline: 4 },
  // align-self: 0 is auto, the others are the align-items value plus one
  "align-self": { stretch: 1, start: 2, "flex-start": 2, center: 3, end: 4, "flex-end": 4, baseline: 5 },
  "justify-content": { start: 0, "flex-start": 0, center: 1, end: 2, "flex-end": 2, "space-between": 3, "space-around": 4, "space-evenly": 5 },
  "align-content": { start: 1, "flex-start": 1, center: 2, end: 3, "flex-end": 3, "space-between": 4, "space-around": 5, "space-evenly": 6, stretch: 7 },
  "overflow-x": { visible: 0, scroll: 1, hidden: 2 },
  "overflow-y": { visible: 0, scroll: 1, hidden: 2 },
};

class Skip extends Error {}
const skip = reason => { throw new Skip(reason); };

/** The few XML forms these files use: elements, double-quoted attributes, text. */
export function parse(xml) {
  const root = { tag: "", attrs: {}, children: [], text: "" }, stack = [root];
  for (const m of xml.matchAll(/<(\/?)([a-z-]+)((?:\s+[a-z-]+="[^"]*")*)\s*(\/?)>|([^<]+)/g)) {
    const [, close, tag, attrs, empty, text] = m;
    const top = stack.at(-1);
    if (text !== undefined) { top.text += text.trim(); continue; }
    if (close) { if (stack.pop().tag !== tag) throw Error("unbalanced " + tag); continue; }
    const node = { tag, attrs: {}, children: [], text: "" };
    for (const a of attrs.matchAll(/([a-z-]+)="([^"]*)"/g)) node.attrs[a[1]] = a[2];
    top.children.push(node);
    if (!empty) stack.push(node);
  }
  if (stack.length !== 1) throw Error("unclosed element");
  return root.children[0];
}
const child = (node, tag) => node.children.find(c => c.tag === tag) ?? skip("no <" + tag + ">");

function length(name, value) {
  const m = /^(-?[0-9.]+(?:e-?[0-9]+)?)(px|%)$/.exec(value);
  if (m) return [m[2] === "px" ? PX : PCT, Number(m[1])];
  if ((name === "width" || name === "height" || name === "flex-basis") && value in SIZE_WORDS) return [SIZE_WORDS[value], 0];
  if (value === "auto" && ["left", "top", "right", "bottom"].includes(name)) return undefined;
  if (value === "auto" && name.startsWith("margin")) skip("margin auto: an inline style value cannot express it (only class compilation writes MAR_AUTO)");
  skip(`length syntax ${name}=${value.replace(/[0-9.]+/g, "N")}`);
}

function style(node) {
  if (node.tag === "text") skip("text node (measured differently)");
  if (node.tag !== "div") skip("element " + node.tag);
  if (node.text) skip("has text");
  const out = new Map();
  // Every box of the upstream page starts as `display: flex`.
  if (!("display" in node.attrs)) out.set(P.display, [PX, 1]);
  for (const [name, value] of Object.entries(node.attrs)) {
    if (name === "direction") { if (value !== "ltr") skip("direction: rtl"); continue; }
    if (!(name in P)) skip("property " + name);
    if (LENGTH.has(name)) {
      const v = length(name, value);
      if (v) out.set(P[name], v);
    } else if (name === "flex-grow" || name === "flex-shrink") {
      if (!Number.isFinite(Number(value))) skip(name + " is not a number");
      out.set(P[name], [PX, Number(value)]);
    } else {
      const v = ENUM[name][value];
      if (v === undefined) skip(`${name}: ${value}`);
      out.set(P[name], [PX, v]);
    }
  }
  return [...out].map(([p, [mode, v]]) => `${p}:${mode}:${v}`).join(",");
}

/** One test file -> { viewport, nodes: [{depth, style}], boxes: [[x,y,w,h]], checks } */
export function convertCase(xml) {
  const test = parse(xml);
  if (test.attrs["use-rounding"] !== "true") skip("use-rounding=false");
  const viewport = child(test, "viewport").attrs;
  const input = child(test, "input").children, expected = child(test, "expectations").children;
  if (input.length !== 1 || expected.length !== 1) skip("more than one root");
  const nodes = [], boxes = [];
  const walk = (node, depth) => { nodes.push({ depth, style: style(node) }); for (const c of node.children) walk(c, depth + 1); };
  walk(input[0], 0);
  const read = node => {
    boxes.push(["x", "y", "width", "height"].map(k => { const n = Number(node.attrs[k]); if (!Number.isFinite(n)) skip("the expectation lacks " + k); return n; }));
    node.children.forEach(read);
  };
  read(expected[0]);
  if (nodes.length !== boxes.length) skip("node count differs from expected");
  const size = key => viewport[key] === "max-content" ? 0 : Number(/^([0-9.]+)px$/.exec(viewport[key])?.[1] ?? skip("viewport " + viewport[key]));
  const vp = [size("width"), size("height")];
  const root = input[0].attrs;
  if (Object.keys(root).some(k => k.startsWith("margin"))) skip("the root has a margin");
  // The wrapper that stands for the viewport has a definite size; under `max-content` a percentage on the root would see it.
  if ((vp[0] === 0 || vp[1] === 0) && Object.entries(root).some(([k, v]) => k !== "direction" && v.endsWith("%"))) skip("the root uses percentages while the viewport is max-content");
  // Counted in the source file, not in what was converted above.
  const checks = (xml.slice(xml.indexOf("<expectations")).match(/<node\b/g) ?? []).length;
  return { viewport: vp, nodes, boxes, checks };
}

export const render = (id, c) => [`C ${id} ${c.viewport[0]} ${c.viewport[1]} ${c.checks}`,
  ...c.nodes.map(n => `N ${n.depth} ${n.style}`), ...c.boxes.map(b => `E ${b.join(" ")}`)].join("\n") + "\n";

/** One wrong expected number; the case still has the same nodes. */
export function sabotage(c) {
  const boxes = c.boxes.map(b => [...b]);
  boxes.at(-1)[2] += 7;
  return { ...c, boxes };
}

export function convert(dir, { limit = 150 } = {}) {
  const all = [], skipped = {};
  for (const group of ["block", "flex", "leaf"]) {
    const base = join(dir, "taffy/tests/xml", group);
    for (const file of readdirSync(base).filter(f => f.endsWith("__border_box_ltr.xml")).sort()) {
      const id = group + "/" + file.slice(0, -"__border_box_ltr.xml".length);
      try { all.push({ id, ...convertCase(readFileSync(join(base, file), "utf8")) }); } catch (e) {
        if (!(e instanceof Skip)) throw Error(`${id}: ${e.message}`);
        skipped[e.message] = (skipped[e.message] ?? 0) + 1;
      }
    }
  }
  const source = all.length + Object.values(skipped).reduce((a, b) => a + b, 0);
  const n = Math.min(limit, all.length);
  const cases = Array.from({ length: n }, (_, i) => all[Math.floor(i * all.length / n)]);
  if (all.length > n) skipped["mappable but not sampled (evenly spaced sampling)"] = all.length - n;
  return { cases, accounting: { source, converted: cases.length, skipped } };
}

export function selfTest() {
  const xml = `<test use-rounding="true"><viewport width="max-content" height="max-content"/><input>
<div width="10px" direction="ltr"><div display="block" margin-left="5%"/></div></input>
<expectations><node x="0" y="0" width="10" height="0"><node x="0" y="0" width="10" height="0"/></node></expectations></test>`;
  const c = convertCase(xml);
  if (c.checks !== 2 || c.nodes[1].style !== "27:1:0,24:2:5" || c.nodes[0].style !== "27:1:1,0:1:10") throw Error("taffy converter: " + JSON.stringify(c));
  for (const bad of [xml.replace('display="block"', 'float="left"'), xml.replace('margin-left="5%"', 'margin-left="auto"')]) {
    let refused = false;
    try { convertCase(bad); } catch (e) { refused = e instanceof Skip; }
    if (!refused) throw Error("taffy converter accepted what it cannot express");
  }
  if (sabotage(c).boxes[1][2] !== 17 || c.boxes[1][2] !== 10) throw Error("taffy sabotage");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [out, ...rest] = process.argv.slice(2);
  selfTest();
  const limit = rest.includes("--limit") ? Number(rest[rest.indexOf("--limit") + 1]) : 150;
  const { cases, accounting } = convert(fetchSource("taffy").dir, { limit });
  if (accounting.source !== accounting.converted + Object.values(accounting.skipped).reduce((a, b) => a + b, 0)) throw Error("accounting");
  writeFileSync(out, cases.map(c => render(c.id, rest.includes("--sabotage") ? sabotage(c) : c)).join(""));
  console.log("accounting " + JSON.stringify(accounting));
}
