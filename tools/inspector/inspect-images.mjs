// Run after inspect-archive --gui with an offscreen Vulkan or Metal device.
// Two consumers share a single 1x1 RGBA allocation. Require an actual
// texture upload: a reference frame cannot satisfy this test.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { startPage } from "./inspect-page.mjs";

const source = `import { View, Image } from "@lapisui/core";
import { renderNativeTest } from "@lapisui/core/native-test";
import { signal } from "@lapisui/core/signals";
const wide = signal(true);
const pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
function App() {
  return <View class="w-full h-full">
    <Image src={pixel} class={wide.value ? "size-8" : "size-4"}/>
    <Image src={pixel} class="size-8"/>
  </View>;
}
const app = renderNativeTest(App, { width: 128, height: 128, mode: "vsync" });
async function loop() {
  for (let i = 0; i < 12; i++) await app.frameAsync();
  console.error("[probe] ready");
}
void loop();
setInterval(() => {}, 100);
`;

test("Dynamic CSS and native Image/GPU ownership in a V8 heap snapshot", { timeout: 300000 }, async t => {
  const { c, dir } = await startPage(t, source, { LITH_UI_RENDERER: "platform", LITH_UI_GPU: "1" });
  const { root } = await c.call("DOM.getDocument", { depth: -1 });
  const children = n => [n, ...(n.children ?? []).flatMap(children)];
  const images = children(root).filter(n => n.sourceLocation?.lineNumber === 8 || n.sourceLocation?.lineNumber === 9);
  assert.equal(images.length, 2);
  const { matchedCSSRules } = await c.call("CSS.getMatchedStylesForNode", { nodeId: images[0].nodeId });
  assert.match(matchedCSSRules[0].rule.selectorList.text, /^\.lapis-class-\d+$/);
  const { header } = await c.event("CSS.styleSheetAdded");
  assert.equal(header.styleSheetId, matchedCSSRules[0].rule.styleSheetId);
  assert.deepEqual([header.startLine, header.startColumn], [8, source.split("\n")[8].indexOf("class=")]);

  await c.call("HeapProfiler.takeHeapSnapshot");
  const file = join(dir, "images.heapsnapshot");
  const chunks = [];
  do {
    chunks.push((await c.event("HeapProfiler.addHeapSnapshotChunk")).chunk);
  } while (!chunks.at(-1).trimEnd().endsWith("]}"));
  writeFileSync(file, chunks.join(""));
  const { snapshot, nodes, edges, strings } = JSON.parse(readFileSync(file, "utf8"));
  const { node_fields: nf, edge_fields: ef, node_types: nt, edge_types: et } = snapshot.meta;
  assert.equal(nodes.length, snapshot.node_count * nf.length);
  assert.equal(edges.length, snapshot.edge_count * ef.length);
  const native = new Map();
  let cursor = 0;
  for (let i = 0; i < nodes.length; i += nf.length) {
    const field = name => nodes[i + nf.indexOf(name)];
    const end = cursor + field("edge_count") * ef.length;
    const name = strings[field("name")];
    if (name.startsWith("Lapis / ")) {
      assert.equal(nt[0][field("type")], "native");
      const targets = [];
      for (let j = cursor; j < end; j += ef.length) {
        if (et[0][edges[j]] === "internal" && strings[edges[j + 1]] === "resource") targets.push(edges[j + 2]);
      }
      native.set(i, { name, bytes: field("self_size"), targets });
    }
    cursor = end;
  }
  assert.equal(cursor, edges.length);
  const rows = [...native.values()];
  console.error(rows);
  const owners = rows.filter(r => r.name.startsWith("Lapis / ImageHandle #"));
  assert.equal(owners.length, 1);
  const owned = owners[0].targets.map(i => native.get(i));
  assert.equal(owned.length, 3);
  const scenes = new Set();
  for (const kind of ["CpuImage", "GpuTexture", "Lease"]) {
    const matches = rows.filter(r => r.name.startsWith("Lapis / " + kind + " #"));
    assert.equal(matches.length, 1, kind);
    const [row] = matches;
    assert.ok(owned.includes(row));
    scenes.add(row.name.match(/ scene (\d+)/)[1]);
    if (kind === "Lease") assert.ok(row.bytes > 0);
    else assert.equal(row.bytes, 4);
    assert.equal(row.name.endsWith(" (estimated)"), kind === "GpuTexture");
  }
  assert.equal(scenes.size, 1);
});
