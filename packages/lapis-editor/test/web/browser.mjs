// Run with node --experimental-import-meta-resolve. Serve original ESM sources,
// including npm package exports. Type stripping is confined to workspace TS.
import { createServer } from "node:http"
import { readFileSync } from "node:fs"
import { stripTypeScriptTypes } from "node:module"
import { fileURLToPath } from "node:url"
import * as ts from "../../../../tools/lib/typescript.mjs"

function modules() {
  const files = new Map(),
    paths = new Map(),
    scopes = {}
  function load(url) {
    if (paths.has(url)) return paths.get(url)
    const route = "/m/" + paths.size + "/" + encodeURIComponent(url.split("/").pop())
    paths.set(url, route)
    const code = readFileSync(fileURLToPath(url), "utf8")
    const js = url.endsWith(".ts") ? stripTypeScriptTypes(code) : code
    files.set(route, js)
    const imports = (scopes[route] = {})
    const source = ts.parse("module.js", js)
    for (const n of source.statements) {
      if (!(ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) || !n.moduleSpecifier) continue
      const id = n.moduleSpecifier.text
      const path = load(import.meta.resolve(id, url))
      const key = id.startsWith(".") ? new URL(id, "http://localhost" + route).pathname : id
      imports[key] = path
    }
    return route
  }
  const entry = load(import.meta.resolve("./browser.ts"))
  const html = `<!doctype html><meta charset="utf-8"><body>
    <script type="importmap">${JSON.stringify({ scopes })}</script>
    <script type="module">
    const log = line => window.webkit?.messageHandlers?.log
      ? window.webkit.messageHandlers.log.postMessage(line) : console.log(line)
    window.addEventListener("error",e => log("ERROR "+e.message+" "+e.filename+":"+e.lineno))
    try {
      const {run} = await import("${entry}")
      await run(log)
      log("DONE")
    } catch (e) { log("ERROR "+e+" "+e.stack) }
    </script>`
  return { html, files }
}
let graph
createServer((req, res) => {
  try {
    res.setHeader("Cache-Control", "no-store")
    if (req.url === "/") {
      graph = modules()
      res.setHeader("Content-Type", "text/html")
      res.end(graph.html)
    } else if (graph?.files.has(req.url)) {
      res.setHeader("Content-Type", "text/javascript")
      res.end(graph.files.get(req.url))
    } else {
      res.writeHead(404)
      res.end()
    }
  } catch (e) {
    console.error(e)
    res.writeHead(500)
    res.end(String(e))
  }
}).listen(Number(process.argv[2] ?? 18573), "127.0.0.1", () => console.log("browser ready"))
