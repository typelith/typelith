import { mount } from "../../src/web/mount.ts"
import { type Child } from "@lapisui/core"
import { editor, type EditorView, type GetPos, type State, type Decoration } from "../../src/web/index.ts"
import {
  writerSpec,
  type Driver,
  type Clock,
  type Sample,
  type Action,
  type Mount,
} from "../contract/protocol.ts"
import { Recorder } from "../contract/run.ts"
import { writerAction } from "../contract/writer.ts"

// Drive browser events on the
// mounted editable root. No dependency on the view's private DOM observer.
export class WebDriver implements Driver {
  host!: HTMLElement
  dom!: HTMLElement
  view!: EditorView
  private app!: { dispose(): void }
  private initial!: Mount
  private before!: State
  private clock!: Clock
  private recorder!: Recorder
  private clipboard: Sample["clipboard"] = null
  private pos?: GetPos
  private destroyed = 0
  private preedit = ""
  mount(initial: Mount, clock: Clock) {
    this.initial = initial
    this.clock = clock
    this.host = document.body.appendChild(document.createElement("article"))
    this.recorder = new Recorder()
    this.destroyed = 0
    this.clipboard = null
    this.pos = undefined
    this.preedit = ""
    const schema = editor.schema(writerSpec)
    const items: Decoration<Child>[] =
      initial.widget === undefined
        ? []
        : [
            {
              type: "widget",
              pos: initial.widget,
              key: "widget",
              side: 1,
              render: (_, pos) => {
                this.pos = pos
                return "◆"
              },
            },
          ]
    this.app = mount(
      () =>
        editor.Editor(
          {
            schema,
            doc: schema.parse(initial.doc),
            selection: initial.selection,
            readOnly: initial.readOnly,
            now: clock.now,
            pairs: [
              { left: "“", right: "”" },
              { left: "「", right: "」" },
            ],
            plugins: [
              {
                key: "fixture",
                filterTransaction: () => !initial.veto,
                decorations: () => items,
                destroy: () => {
                  this.destroyed++
                },
              },
              this.recorder,
            ],
          },
          view => {
            if (view) this.view = view
          },
        ),
      this.host,
    )
    this.dom = this.host.querySelector("[data-lapis-editor]")!
    this.before = this.view.state
    this.view.focus()
  }
  inject(action: Action): boolean {
    const { view, dom, clock } = this,
      { state, dispatch } = view
    const meta = { origin: "command" as const, time: clock.now() }
    const composition = (type: string, data: string) =>
      dom.dispatchEvent(new CompositionEvent(type, { data, bubbles: true }))
    switch (action.type) {
      case "type":
        dom.dispatchEvent(
          new InputEvent("beforeinput", {
            inputType: "insertText",
            data: action.text,
            bubbles: true,
            cancelable: true,
          }),
        )
        return state !== view.state
      case "preedit":
        if (!view.composing) composition("compositionstart", "")
        composition("compositionupdate", (this.preedit = action.text))
        return view.composing
      case "commit":
      case "cancel":
        composition("compositionend", action.type === "cancel" ? "" : this.preedit)
        return !view.composing
      case "key": {
        const mod = !!(action.mods & 2),
          mac = /Mac|iPhone|iPad/.test(navigator.platform)
        const event = new KeyboardEvent("keydown", {
          key: action.key,
          bubbles: true,
          cancelable: true,
          ctrlKey: mod && !mac,
          metaKey: mod && mac,
          shiftKey: !!(action.mods & 1),
        })
        dom.dispatchEvent(event)
        // Synthetic keydown has no default editing action. WebKit may delegate
        // Enter to beforeinput immediately after an IME confirmation.
        if (!event.defaultPrevented && action.key === "Enter") {
          const edit = new InputEvent("beforeinput", {
            inputType: "insertParagraph",
            bubbles: true,
            cancelable: true,
          })
          dom.dispatchEvent(edit)
          return edit.defaultPrevented
        }
        return event.defaultPrevented
      }
      case "copy":
      case "paste": {
        const data = new DataTransfer()
        if (action.type === "paste") data.setData("text/plain", action.text)
        dom.dispatchEvent(
          new ClipboardEvent(action.type, { clipboardData: data, cancelable: true, bubbles: true }),
        )
        if (action.type === "paste") return state !== view.state
        const record = data.getData("application/x-lapis-slice+json")
        if (!record) return false
        this.clipboard = { text: data.getData("text/plain"), slice: JSON.parse(record).slice }
        return true
      }
      case "select":
        return dispatch(state.tr(meta).setSelection(action.selection))
      case "slice":
        return dispatch(state.tr({ ...meta, origin: "paste" }).replaceSelection(action.slice))
      case "undo":
      case "redo":
        return view.run(editor.commands[action.type])
      case "parse":
        try {
          state.schema.parse(action.input)
          return true
        } catch {
          return false
        }
      case "remote":
        return dispatch(
          state.tr({ ...meta, origin: "remote", addToHistory: false }).insertText(action.text, action.pos),
        )
      case "stale":
        return dispatch(this.before.tr(meta))
      case "destroy":
        view.destroy()
        return true
      case "slash":
      case "moveDown":
      case "replaceAll":
        return writerAction(view, this.initial, clock, action)!
    }
  }
  sample(consumed: boolean): Sample {
    const { doc, selection, storedMarks, undoDepth, redoDepth } = this.view.state
    const clipboard = this.clipboard
    this.clipboard = null
    return {
      consumed,
      commits: this.recorder.drain(),
      doc: doc.toJSON(),
      selection,
      storedMarks,
      undoDepth,
      redoDepth,
      composing: this.view.composing,
      clipboard,
      ...(this.initial.widget !== undefined ? { widget: this.pos?.() ?? null } : {}),
      ...(this.destroyed ? { destroyed: this.destroyed } : {}),
    }
  }
  dispose() {
    this.app.dispose()
    this.host.remove()
  }
}
export function webDriver(): Driver {
  return new WebDriver()
}
