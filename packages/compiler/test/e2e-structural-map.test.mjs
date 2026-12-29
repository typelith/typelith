import assert from "node:assert/strict"
import {execFileSync} from "node:child_process"
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from "node:fs"
import {tmpdir} from "node:os"
import {join} from "node:path"
import {it} from "node:test"
import {fileURLToPath} from "node:url"
import {nativeLith} from "../../../tools/lib/native-lith.mjs"

it("keeps structural and Array.map result representations separate", t => {
  const dir = mkdtempSync(join(tmpdir(), "structural-map-"))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  const main = join(dir, "main.ts")
  writeFileSync(main, `
    interface Mapping { map(pos: number): number }
    class Offset { map(pos: number) { return pos + 2 } }
    function shift(m: Mapping) { return m.map(5) + 1 }
    interface List { map(f: (n: number) => number): number[] }
    function twice(m: List) { return m.map(n => n * 2) }
    console.log(shift(new Offset()), twice([2, 4]).join(","))
  `)
  const run = (command, ...args) => execFileSync(command, [...args, main], {encoding: "utf8"})
  assert.equal(run(nativeLith(), "run"), run(process.execPath))
})

it("checks a cast to an interface of the program's own .d.ts like any other", t => {
  const dir = mkdtempSync(join(tmpdir(), "ambient-iface-"))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  mkdirSync(join(dir, "src"))
  writeFileSync(join(dir, "package.json"), '{"name":"ambient-iface","type":"module"}')
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
    extends: fileURLToPath(new URL("../../tsconfig/tsconfig.json", import.meta.url)), include: ["src"],
  }))
  writeFileSync(join(dir, "src/globals.d.ts"), "interface Extra { n: number }\n")
  writeFileSync(join(dir, "src/main.ts"), `
    interface Twin { n: number }
    const show = (f: () => number): string => { try { return String(f()) } catch (e) { return e instanceof TypeError ? "TypeError" : "unexpected" } }
    const own = (x: unknown): string => show(() => (x as Twin).n)
    const ambient = (x: unknown): string => show(() => (x as Extra).n)
    for (const x of [{ n: 2 }, { n: "2" }, 1]) console.log(own(x), ambient(x))
  `)
  const run = () => execFileSync(nativeLith(), ["run", "--project", join(dir, "tsconfig.json")], {encoding: "utf8"})
  const rows = run().trim().split("\n").map(row => row.split(" "))
  assert.deepEqual(rows, [["2", "2"], ["TypeError", "TypeError"], ["TypeError", "TypeError"]])
})
