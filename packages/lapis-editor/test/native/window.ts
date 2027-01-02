import { View, Window, cls } from "@lapisui/core"
import { editor } from "../../src/native/index.ts"
import { writerSpec } from "../contract/protocol.ts"

async function main() {
  const schema = editor.schema(writerSpec)
  const doc = schema.doc([
    schema.node("paragraph"),
    schema.node("paragraph", {}, [schema.text("第二段 · 東京")]),
  ])
  const win = Window.open(
    () =>
      View({
        class: cls("p-6 text-xl"),
        children: editor.Editor(
          {
            schema,
            doc,
            now: () => Date.now(),
            plugins: [
              {
                key: "record",
                applied(change, state) {
                  console.log(
                    JSON.stringify({
                      steps: change.steps,
                      doc: state.doc.toJSON(),
                      selection: state.selection,
                      marks: state.storedMarks,
                      undo: state.undoDepth,
                      redo: state.redoDepth,
                    }),
                  )
                },
              },
            ],
          },
          view => view?.focus(),
        ),
      }),
    { width: 720, height: 480 },
  )
  await win.closed
}
main()
