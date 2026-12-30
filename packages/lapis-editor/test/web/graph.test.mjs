import assert from "node:assert/strict"
import { test } from "node:test"
import { realpathSync, readFileSync, readdirSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { pathToFileURL } from "node:url"
import { join, resolve } from "node:path"
import * as ts from "../../../../tools/lib/typescript.mjs"

const root = resolve(import.meta.dirname, "../..")
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
function imports(file) {
  const result = []
  const src = ts.parse(file, readFileSync(file, "utf8"))
  function visit(n) {
    if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) {
      if (n.moduleSpecifier) result.push(n.moduleSpecifier.text)
    } else if (ts.isImportTypeNode(n)) result.push(n.argument.literal.text)
    else if (
      ts.isCallExpression(n) &&
      (n.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(n.expression) && n.expression.text === "require"))
    ) {
      assert(ts.isStringLiteralLikeNode(n.arguments[0]), "non-static dependency in " + file)
      result.push(n.arguments[0].text)
    }
    n.forEachChild(visit)
  }
  visit(src)
  return result
}
test("no npm runtime dependency besides the workspace Lapis package", () => {
  assert.deepEqual(manifest.dependencies, { "@lapisui/core": "workspace:*" })
})
test("one kernel: both entries share core/, neither reaches the other platform, no ProseMirror", () => {
  const entry = manifest.exports["."]
  assert.equal(entry.lith, "./src/native/index.ts")
  assert.equal(entry.browser, "./src/web/index.ts")
  assert.equal(entry.default, entry.browser)
  for (const mode of ["lith", "browser", "default"]) {
    const result = execFileSync(
      process.execPath,
      [
        "--conditions=" + mode,
        "--input-type=module",
        "-e",
        'console.log(import.meta.resolve("@lapisui/editor"))',
      ],
      { cwd: root, encoding: "utf8" },
    )
    assert.equal(result.trim(), pathToFileURL(join(root, entry[mode])).href)
  }
  const web = join(root, "src/web") + "/",
    native = join(root, "src/native") + "/",
    kernel = realpathSync(join(root, "src/core/view.ts"))
  for (const mode of ["browser", "lith", "types"]) {
    const seen = new Set()
    const options = {
      rootDirs: [resolve(root, ".."), resolve(root, "node_modules/.cache/editor-style/packages")],
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      customConditions: mode === "lith" ? ["typelith", "lith"] : [mode],
      resolvePackageJsonExports: true,
      allowImportingTsExtensions: true,
    }
    const sourceOptions = {
      ...options,
      paths: {
        "@lapisui/compiler/*": [resolve(root, "../lapis-compiler/src/*.ts")],
        lapis: [resolve(root, "../lapis/src/index.ts")],
        "@lapisui/core/signals": [resolve(root, "../lapis/src/signals/index.ts")],
        "@lapisui/core/*": [resolve(root, "../lapis/src/*.ts")],
      },
    }
    function walk(file) {
      file = realpathSync(file)
      if (seen.has(file)) return
      seen.add(file)
      if (mode !== "browser")
        assert(!file.startsWith(web) || file === join(web, "public.d.ts"), mode + " resolves " + file)
      else assert(!file.startsWith(native), mode + " resolves " + file)
      for (const name of imports(file)) {
        const resolved = ts.resolveImport(name, file, options) ??
          ts.resolveImport(name, file, sourceOptions)
        assert.doesNotMatch(name + " " + (resolved?.packageId?.name ?? ""), /prosemirror/i, file)
        if (resolved) walk(resolved.resolvedFileName)
        else if (!/^(lith:|node:)/.test(name)) assert.fail("unresolved " + name + " in " + file)
      }
    }
    if (mode === "browser") {
      walk(join(root, entry.browser))
      assert(seen.has(kernel), "browser graph uses the shared kernel")
    } else {
      const dir = join(root, mode === "types" ? "src/api" : "src/native")
      walk(join(root, manifest.exports["./extensions"]))
      walk(join(root, entry[mode]))
      for (const f of readdirSync(dir, { recursive: true })) if (/\.[cm]?[jt]sx?$/.test(f)) walk(join(dir, f))
      if (mode === "lith") assert(seen.has(kernel), "native graph uses the shared kernel")
      console.log(mode, seen.size, "files resolved")
    }
  }
})
