import { test } from "node:test"
import assert from "node:assert/strict"
import { resolve, dirname } from "node:path"
import { readFileSync } from "node:fs"
import * as ts from "../../../../tools/lib/typescript.mjs"

function nativeConfig() {
  const file = resolve(import.meta.dirname, "tsconfig.lith.json")
  return ts.api().parseConfigFile(file)
}

test("the native editor core type-checks with checked indexed access", () => {
  const parsed = nativeConfig()
  assert.equal(parsed.options.noUncheckedIndexedAccess, true)
  const lib = resolve(import.meta.dirname, "../../../std/lib.d.ts")
  const { program } = ts.createProgram([lib, ...parsed.fileNames], {
    ...parsed.options, noLib: true, types: [], target: ts.ScriptTarget.ESNext,
  })
  const core = resolve(import.meta.dirname, "../../src/core")
  const files = program.getSourceFileNames().filter(f => dirname(f) === core)
  assert.ok(files.length > 0)
  const errors = files.flatMap(f => program.getSemanticDiagnostics(f))
  assert.equal(errors.length, 0, ts.formatDiagnostics(errors, ts.api()))
})

test("native resolution graph includes the editable host and excludes all ProseMirror edges", () => {
  const parsed = nativeConfig()
  const entry = resolve(import.meta.dirname, "../../src/native/index.ts")
  const seen = new Set()
  const queue = [entry]
  while (queue.length) {
    const path = queue.pop()
    if (seen.has(path)) continue
    seen.add(path)
    assert.doesNotMatch(path, /prosemirror/i)
    const code = readFileSync(path, "utf8")
    const src = ts.parse(path, code)
    function edge(specifier) {
      assert.ok(ts.isStringLiteralLikeNode(specifier), "non-literal import at " + path)
      const name = specifier.text
      assert.doesNotMatch(name, /prosemirror/i)
      if (name.startsWith("lith:")) return
      const dep = ts.resolveImport(name, path, parsed.options)
      assert.ok(dep, "unresolved " + name + " from " + dirname(path))
      queue.push(dep.resolvedFileName)
    }
    function visit(node) {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier)
        edge(node.moduleSpecifier)
      if (ts.isImportTypeNode(node)) edge(node.argument.literal)
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
        edge(node.arguments[0])
      node.forEachChild(visit)
    }
    visit(src)
  }
  assert.ok([...seen].some(f => f.endsWith("/host/native/editable.ts")))
  console.log("checked", seen.size, "native modules")
})
