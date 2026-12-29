import {it} from "node:test"
import assert from "node:assert/strict"
import {compileSource} from "./support/front-end.mjs"

for (const source of [
  "declare class Box { readonly size: number }\nexport default Box",
  "export default Box\ndeclare class Box { readonly size: number }",
]) {
  it("resolves an ambient default identifier to its class: " + source.split("\n")[0], async () => {
    const out = await compileSource(
      'import Box from "./box.js"; export function size(b: Box) { return b.size }',
      {}, {"box.d.ts": source})
    const entry = [...out.tirModules].find(([key]) => key.endsWith("box.d.ts"))
    assert.ok(entry)
    const [key, seg] = entry
    assert.equal(seg.exportCount, 1)
    assert.equal(seg.getExport(0).exportName, "default")
    assert.equal(seg.resolveDefKey(seg.getExport(0).targetDef), key + "#Box")
  })
}
