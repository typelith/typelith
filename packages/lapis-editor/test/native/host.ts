import { signal } from "@lapisui/core/signals"
import { Text, For, type Child } from "@lapisui/core"
import { renderNativeTest, type NativeTestApp } from "@lapisui/core/testing"
import { editor } from "../../src/native/index.ts"
import { MountedEditorView } from "../../src/core/view.ts"
import type { GetPos, Plugin, Transaction } from "../../src/api/index.ts"
import {
  writerSpec,
  type Action,
  type Clock,
  type Driver,
  type Mount,
  type Sample,
} from "../contract/protocol.ts"
import { Recorder } from "../contract/run.ts"

export class NativeDriver implements Driver {
  writerInput(_view: MountedEditorView, _initial: Mount, _clock: Clock, action: Action): boolean | undefined {
    if (action.type === "slash" || action.type === "moveDown" || action.type === "replaceAll")
      throw new Error("Writer action requires the Writer driver")
    return undefined
  }
  private view: MountedEditorView | undefined
  // Class tables belong to the application. Each mounted editor still gets
  // its own render scope, surface, clock, plugin instances and history.
  private readonly roots = signal<Array<() => Child>>([])
  private readonly app: NativeTestApp
  constructor() {
    const roots = this.roots
    this.app = renderNativeTest(
      () =>
        For({
          get each() {
            return roots.value
          },
          children: make => make(),
        }),
      { width: 640, height: 480 },
    )
  }
  private clock: Clock | undefined
  private initial: Mount | undefined
  private recorder: Recorder | undefined
  private stale: Transaction | undefined
  private position: GetPos | undefined
  private destroyed = 0
  mount(initial: Mount, clock: Clock) {
    this.clock = clock
    this.initial = initial
    this.recorder = new Recorder()
    this.position = undefined
    this.destroyed = 0
    const schema = editor.schema(writerSpec)
    let anchor = initial.widget
    const plugin: Plugin<Child> = {
      key: "probe",
      filterTransaction: () => !initial.veto,
      applied: change => {
        if (anchor !== undefined)
          anchor = change.mapping.deleted(anchor, 1) ? undefined : change.mapping.map(anchor, 1)
      },
      decorations: () =>
        anchor === undefined
          ? []
          : [
              {
                type: "widget",
                pos: anchor,
                key: "test",
                side: 1,
                render: (_view, getPos) => {
                  this.position = getPos
                  return Text({ children: "•" })
                },
              },
            ],
      destroy: () => {
        this.destroyed++
      },
    }
    this.roots.value = [
      () =>
        editor.Editor(
          {
            schema,
            doc: schema.parse(initial.doc),
            selection: initial.selection,
            now: clock.now,
            readOnly: !!initial.readOnly,
            plugins: [plugin, this.recorder!],
            pairs: [
              { left: "“", right: "”" },
              { left: "「", right: "」" },
            ],
          },
          v => {
            if (v) this.view = v as MountedEditorView
          },
        ),
    ]
    this.app.frame()
    this.view!.focus()
    this.app.frame()
    this.stale = this.view!.state.tr({ origin: "command", time: clock.now() }).setSelection(initial.selection)
  }
  inject(action: Action): boolean {
    const v = this.view!,
      s = v.state,
      app = this.app
    const time = s.now()
    v.consumed = false
    const send = (tr: Transaction | null) => tr !== null && v.dispatch(tr)
    let result = this.writerInput(v, this.initial!, this.clock!, action)
    switch (action.type) {
      case "type":
        app.ime.commit(action.text)
        break
      case "preedit":
        app.ime.compose(action.text)
        break
      case "commit":
        app.ime.unmark()
        break
      case "cancel":
        app.ime.cancel()
        break
      case "key":
        app.press(action.key, action.mods)
        break
      case "paste":
        v.pasteTransfer({ text: action.text, files: [] })
        break
      case "copy":
        app.press("c", 2)
        break
      case "undo":
      case "redo":
        result = v.run(editor.commands[action.type])
        break
      case "select":
        result = v.select(action.selection)
        break
      case "slice":
        result = send(s.tr({ origin: "paste", time }).replaceSelection(action.slice))
        break
      case "remote":
        result = send(
          s.tr({ origin: "remote", time, addToHistory: false }).insertText(action.text, action.pos),
        )
        break
      case "stale":
        result = send(this.stale!)
        break
      case "destroy":
        v.destroy()
        return true
      case "parse":
        try {
          s.schema.parse(action.input)
          result = true
        } catch (e) {
          if (!(e instanceof RangeError || e instanceof TypeError)) throw e
          result = false
        }
        break
    }
    app.frame()
    v.host.flush()
    return result ?? v.consumed
  }
  sample(consumed: boolean): Sample {
    const v = this.view!,
      s = v.state,
      c = v.clipboard
    v.clipboard = null
    return {
      consumed,
      commits: this.recorder!.drain(),
      doc: s.doc.toJSON(),
      selection: s.selection,
      storedMarks: s.storedMarks,
      clipboard: c?.slice ? { text: c.text, slice: c.slice } : null,
      composing: v.composing,
      undoDepth: s.undoDepth,
      redoDepth: s.redoDepth,
      ...(this.initial!.widget === undefined ? {} : { widget: this.position?.() ?? null }),
      ...(v.destroyed ? { destroyed: this.destroyed } : {}),
    }
  }
  dispose() {
    this.roots.value = []
    this.app.frame()
    if (!this.view?.destroyed || this.destroyed !== 1) throw new Error("editor teardown")
    this.view = undefined
  }
  close() {
    this.app.dispose()
  }
}
