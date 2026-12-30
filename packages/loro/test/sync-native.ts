import { For, type Child } from "@lapisui/core"
import { signal } from "@lapisui/core/signals"
import { renderNativeTest } from "@lapisui/core/testing"
import { editor, type EditorView } from "@lapisui/editor"
import { writerSpec } from "../../lapis-editor/test/contract/spec.ts"
import { LoroDoc } from "@typelith/loro"
import { loroSyncPlugin, readEditor } from "@typelith/loro/editor"
import { exerciseSync } from "./sync.ts"

const schema = editor.schema(writerSpec)
// Keep the compositor and its application class table alive across mounts.
const roots = signal<Array<() => Child>>([])
const app = renderNativeTest(() => For({get each() { return roots.value }, children: make => make()}),
  {width: 640, height: 480})
try {
  verifyComposition()
  exerciseSync(schema, editor.commands, (doc, plugin, selection) => {
    roots.value = []
    app.frame()
    const mounted: {view: EditorView | null} = {view: null}
    roots.value = [() => editor.Editor({schema, doc, selection, plugins: [plugin], now: () => 1000},
      current => { mounted.view = current })]
    app.frame()
    if (!mounted.view) throw new Error("Native editor did not mount")
    return mounted.view
  }, action => action())
} finally {
  app.dispose()
}

// Host preedit must stay out of Loro even if a clock read forces a commit.
function verifyComposition(): void {
  const doc = new LoroDoc(33)
  const plugin = loroSyncPlugin(doc)
  const empty = schema.doc([schema.node("paragraph")])
  const mount: {view: EditorView | null} = {view: null}
  roots.value = [() => editor.Editor({schema, doc: empty, plugins: [plugin], now: () => 1000},
    view => { mount.view = view; plugin.attach(view) })]
  try {
    app.frame()
    const view = mount.view
    if (!view) throw new Error("No IME target")
    view.focus()
    app.frame()
    const events: string[] = []
    doc.subscribe(change => { events.push(change) })
    app.ime.compose("ni")
    app.frame()
    doc.commit()
    if (!view.composing || events.length || !readEditor(doc, schema)!.eq(empty)) throw new Error("Leaked preedit")
    app.ime.cancel()
    app.frame()
    if (view.composing || events.length || !view.state.doc.eq(empty)) throw new Error("Saved cancellation")
    app.ime.compose("你")
    app.frame()
    app.ime.unmark()
    app.frame()
    const expected = schema.doc([schema.node("paragraph", {}, [schema.text("你")])])
    if (events.join() !== "local" || !readEditor(doc, schema)!.eq(expected)) throw new Error("IME commit count")
  } finally {
    roots.value = []
    app.frame()
  }
}
