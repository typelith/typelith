import { after, test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buildProgram, runProgram } from "../../../compiler/test/support/build-program.mjs"
import { verify } from "../contract/compare.mjs"

const dir = mkdtempSync(join(tmpdir(), "editor-native-"))
after(() => rmSync(dir, { recursive: true, force: true }))

let sections
/** What the case `name` of program.ts wrote, once it passed. The first call builds the program and runs all of them. */
function lines(name) {
  if (!sections) {
    sections = new Map()
    const program = join(dir, "program")
    buildProgram(["--dev", "--project", join(import.meta.dirname, "tsconfig.lith.json"), "-o", program])
    const start = performance.now()
    const output = runProgram(program, [], { env: { ...process.env, LITH_UI_WINDOW: "0", LITH_UI_RENDERER: "reference" } })
    console.log(`the cases ran for ${Math.round(performance.now() - start)} ms`)
    for (const part of output.split(/^=== (?!passed|failed)/m).slice(1)) {
      const [title, ...rest] = part.trimEnd().split(/\r?\n/)
      sections.set(title, rest)
    }
  }
  const found = sections.get(name)
  assert.ok(found, "the program ended before " + name)
  assert.equal(found.at(-1), "=== passed", found.slice(-4).join("\n"))
  return found.slice(0, -1)
}

test("an edit with a range of its own changes that range of the document, natively", () => {
  assert.equal(lines("ranges").filter(l => l.startsWith("ok ")).length, 11)
})
test("the native editor does what the contract says, in every scenario and back and forth through its history", () => {
  assert.ok(verify(lines("contract").map(l => JSON.parse(l))) > 0)
})
test("a composition keeps its leaf, and a node view follows its node to the end, natively", () => {
  assert.equal(lines("lifecycle").length, 1)
})
test("a key in a document of 1000 blocks is work for one block, natively", () => {
  assert.deepEqual(lines("counters"), ["editor counters 1020 1000 1020"])
})
test("the editor in a window with a title bar of its own compiles", () => {
  buildProgram(["--dev", "--project", join(import.meta.dirname, "tsconfig.window.json"), "-o", join(dir, "window")])
})
