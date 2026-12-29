import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { it } from "node:test"
import { caseBinary } from "../../compiler/test/support/case-binary.mjs"
import { nativeLith } from "../../../tools/lib/native-lith.mjs"

// Cases with tests of their own: each file of cases/ exports `cases` and `tests(binary)`.
const parts = await Promise.all(readdirSync(new URL("cases/", import.meta.url)).sort().map(name => import(new URL("cases/" + name, import.meta.url).href)))

const declaration = "type Options = Required<{html?: boolean, label?: string | undefined}>\n"

// Std behaviour compared with Node: one dev binary, a process per case.
const cases = caseBinary({
  "request-pending-reads": `
    export async function run() {
      const n = 100000
      const body = new ReadableStream<Uint8Array>({ start(c) {
        const byte = new Uint8Array([65])
        for (let i = 0; i < n; i++) c.enqueue(byte)
        c.close()
      } })
      const moved = new Request(new Request("https://example.org/", { method: "POST", body, duplex: "half" }))
      const reader = moved.body!.getReader()
      const reads: Promise<ReadableStreamReadResult<Uint8Array>>[] = []
      for (let i = 0; i < n; i++) reads.push(reader.read())
      let total = 0
      for (const read of reads) total += (await read).value![0]!
      console.log(total, (await reader.read()).done)
    }
  `,
  "null-dict": `
    export function run() {
      const dict: Record<string, string> = Object.create(null)
      const other = Object.create(null)
      for (const key of ["constructor", "toString", "__proto__", "段落"]) {
        console.log(key in dict, key in other)
        dict[key] = key
        console.log(key in dict, dict[key], key in other)
      }
      console.log(Object.keys(dict).join(","))
      delete dict["__proto__"]
      console.log("__proto__" in dict, Object.keys(other).length)
    }
  `,
  "own-property": `
    export function run() {
      const options = {default: undefined, hasOwnProperty: false}
      console.log(Object.prototype.hasOwnProperty.call(options, "default"))
      console.log(Object.prototype.hasOwnProperty.call(options, "toString"))
      const attrs: Record<string, number> = Object.create(null)
      attrs["__proto__"] = 42
      console.log(Object.prototype.hasOwnProperty.call(attrs, "__proto__"))
      console.log(Object.prototype.hasOwnProperty.call("汉字", 1))
      try { Object.prototype.hasOwnProperty.call(null, "x") }
      catch (error) { console.log(error instanceof TypeError) }
    }
  `,
  "typed-indices": `
    export function run() {
      const bytes = new Uint8Array(2)
      for (const key of Reflect.ownKeys(bytes)) {
        console.log(key, Reflect.set(bytes, key, 9 + Number(key)), Reflect.has(bytes, key), Reflect.get(bytes, key) as number)
      }
      console.log(Reflect.has(bytes, "2"), Reflect.get(bytes, "2") as unknown)
    }
  `,
  "indexed-instance": `
    export function run() {
      class Row {
        value = 1
        readonly fixed = 3
        set denied(v: number) { throw new Error("setter called") }
      }
      function put(row: Record<string, unknown>, key: string, value: unknown) {
        try { row[key] = value; console.log(key, row[key]) }
        catch (e) { console.log(key, e instanceof TypeError) }
      }
      const obj = new Row()
      const row = obj as unknown as Record<string, unknown>
      put(row, "value", 42)
      put(row, "extra", 4)
      put(row, "extra", 5)
      put(row, "value", "x")
      put(row, "fixed", 0)
      put(row, "denied", 2)
      console.log(obj.value, obj.fixed)
    }
  `,
  "substr": `
    export function run() {
      const text = "甲😀乙"
      const values = [-Infinity, -6, -2.7, -1, 0, 1, 2.9, 4, 7, Infinity, NaN]
      for (const start of values) {
        console.log(text.substr(start).length, text.substr(start, undefined).length)
        for (const count of values) {
          const part = text.substr(start, count)
          console.log(part.length, part.charCodeAt(0), part.charCodeAt(part.length - 1))
        }
      }
    }
  `,
  "uri": String.raw`
    export function run() {
      let ascii = ""
      for (let i = 0; i < 128; i++) ascii += String.fromCharCode(i)
      for (const s of [ascii, "👩‍💻漢字", "é", "+%2f", ""]) {
        const encoded = encodeURIComponent(s)
        console.log(encoded, decodeURIComponent(encoded) === s)
      }
      console.log(encodeURIComponent(false), encodeURIComponent(-7), decodeURIComponent("%2b+%2F"))
      console.log(decodeURIComponent("\ud800%2b").charCodeAt(0))
      for (const s of ["%", "%ab", "%g1", "%C0%80", "%ed%A0%80", "%F4%90%80%80", "%e2%82", "%e2a%ac"]) {
        try { console.log(decodeURIComponent(s)) } catch (e) { console.log(e instanceof URIError) }
      }
      for (const s of ["\ud800", "a\udc00"]) {
        try { console.log(encodeURIComponent(s)) } catch (e) { console.log(e instanceof URIError) }
      }
    }
  `,
  "calendar-years": `
    export function run() {
      const memo = new Date(1797704491646)
      console.log(memo.toISOString(), memo.toLocaleString())
      for (const timeZone of ["UTC", "Asia/Shanghai", "America/Los_Angeles"]) {
        for (const locale of ["zh-CN", "en-US"]) {
          const options = { timeZone }
          const fmt = new Intl.DateTimeFormat(locale, options)
          for (const year of [1999, 2000, 2015, 2020, 2023, 2024, 2025, 2026]) {
            for (const day of [28, 29, 30, 31, 32, 33, 34, 35, 36]) {
              const date = new Date(Date.UTC(year, 11, day, 18, 21, 31))
              console.log(date.toLocaleString(locale, options), date.toLocaleDateString(locale, options), fmt.format(date))
            }
            const leap = new Date(Date.UTC(year, 1, 29, 4))
            console.log(leap.toLocaleString(locale, options), leap.toLocaleDateString(locale, options), fmt.format(leap))
          }
        }
      }
    }
  `,
  "required": declaration + `
    export function run() {
      const value: Options = {html: false, label: undefined}
      console.log(value.html, value.label)
    }
  `,
  ...Object.assign({}, ...parts.map(part => part.cases)),
}, {
  // The driver bundles only English for a standalone file outside the workspace.
  packageJson: { lith: { locales: ["en-US", "zh-CN"] } },
})

for (const part of parts) part.tests(cases)

it("a moved request drains pending reads without recursive pulls", () => {
  assert.equal(cases.run("request-pending-reads"), "6500000 true\n")
})

for (const [name, title] of [
  ["null-dict", "Object.create(null) has no inherited keys and treats __proto__ as data"],
  ["own-property", "Object.prototype.hasOwnProperty.call borrows the receiver even when shadowed"],
  ["typed-indices", "Reflect.has and get see the typed array elements listed by ownKeys and written by set"],
  ["substr", "substr counts UTF-16 units and clamps relative starts and lengths as in Node"],
  ["uri", "URI components match Node for ASCII, Unicode, malformed escapes and isolated surrogates"],
  ["calendar-years", "native calendar years match Node across local midnights, leap days and ISO week years"],
]) it(title, () => {
  const options = { env: { ...process.env, LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8" } }
  assert.equal(cases.run(name, options), cases.node(name, options))
})

it("writes string-indexed instance data and extension keys with slot checks", () => {
  assert.equal(cases.run("indexed-instance"), "value 42\nextra 4\nextra 5\nvalue true\nfixed true\ndenied true\n42 3\n")
})

it("Required removes optionality without removing explicit undefined", t => {
  assert.equal(cases.run("required"), "false undefined\n")
  const dir = mkdtempSync(join(tmpdir(), "required-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const main = join(dir, "main.ts")
  writeFileSync(main, declaration + "const missing: Options = {html: false}\n")
  assert.throws(() => execFileSync(nativeLith(), ["check", main], { stdio: "pipe" }),
    err => /TS2741.*label/.test(String(err.stderr)))
})
