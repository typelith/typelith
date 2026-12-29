import { measure } from "./source.mjs"
import "./support/source.mjs"
import "./support/dom.mjs"

const { render } = await import("../../lapis/src/index.ts")
const { editor } = await import("@lapisui/editor")
const { writerSpec } = await import("../../lapis-editor/test/contract/spec.ts")
const { exerciseSync } = await import("./sync.ts")
const schema = editor.schema(writerSpec)
const mounts = []
try {
  exerciseSync(schema, editor.commands, (doc, plugin, selection) => {
    const host = document.body.appendChild(document.createElement("main"))
    let view
    const app = render(() => editor.Editor({schema, doc, selection, plugins: [plugin], now: () => 1000},
      current => { view = current }), host)
    mounts.push({app, host})
    if (!view) throw new Error("Web editor did not mount")
    return view
  }, measure)
} finally {
  for (const {app, host} of mounts) {
    await app.dispose()
    host.remove()
  }
}
