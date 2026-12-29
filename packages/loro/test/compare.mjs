import assert from "node:assert/strict"
import {execFileSync, spawnSync} from "node:child_process"
import {resolve} from "node:path"
import {LoroDoc, decodeFrontiers} from "loro-crdt"

const options = {cwd: import.meta.dirname, encoding: "utf8", maxBuffer: 16 * 1024 * 1024}
export function run(entry) {
  return execFileSync(process.execPath, [entry === "sync" ? "sync-web.mjs" : entry + ".ts"], options)
}

// Map iteration order and compression aren't part of the snapshot contract.
// Preserve array order, including mark runs and editor child order.
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (!value || typeof value !== "object") return value
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]))
}
function sorted(ids) {
  return ids.sort((a, b) => a.peer.localeCompare(b.peer) || a.counter - b.counter)
}
export function decode(stdout, entry) {
  const lines = stdout.trimEnd().split("\n")
  const stages = entry === "core" ? ["initial", "merged", "restored"] : ["roundtrip", "concurrent", "reverse", "inverse", "reapply", "import", "typing", "restore"]
  if (entry === "sync") {
    assert.equal(lines.pop(), "sync ok")
    stages.push("paste", "undo", "redo", "remote")
  }
  assert.equal(lines.length, stages.length)
  return lines.map((line, i) => checkpoint(line, stages[i]))
}

function checkpoint(line, expectedStage) {
  const {stage, anchor, head, tree, frontier, snapshot} = JSON.parse(line)
  assert.equal(stage, expectedStage)
  const doc = new LoroDoc()
  doc.import(Uint8Array.from(snapshot))
  const ids = sorted(decodeFrontiers(Uint8Array.from(frontier)))
  assert.deepEqual(ids, sorted(doc.frontiers()))
  if (["initial","merged","restored"].includes(stage)) {
    assert.equal(doc.getMap("doc").get("nodeName"), "doc")
  } else assert.equal(tree.type, "doc")
  return JSON.stringify({stage, anchor, head, tree: canonical(tree), ids, doc: canonical(doc.toJSON())})
}

if (import.meta.main) {
  const [, , entry, binary] = process.argv
  assert.ok(entry === "core" || entry === "sync")
  const expected = decode(run(entry), entry)
  // Report each completed checkpoint even when a later transaction throws.
  const native = spawnSync(resolve(binary), [], options)
  if (native.error) throw native.error
  if (native.stderr) process.stderr.write(native.stderr)
  const lines = native.stdout.trimEnd().split("\n")
  for (let i = 0; i < Math.min(expected.length, lines.length); i++) {
    const {stage} = JSON.parse(expected[i])
    assert.equal(checkpoint(lines[i], stage), expected[i])
    console.log(stage, "matches WASM")
  }
  assert.equal(native.status, 0, native.signal ?? native.stderr)
  if (entry === "sync") assert.equal(lines.pop(), "sync ok")
  assert.equal(lines.length, expected.length)
}
