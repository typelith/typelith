import type { Change, Input, Selection, Transfer } from "../api/index.ts"
import { equalSelection } from "./session.ts"
import { follow } from "./target.ts"
import { bounds, near } from "./transform.ts"
import type { MountedEditorView } from "./view.ts"

/** Pastes; the user hears of it when the caret is where nothing can go, as in a block that is not shown. */
function place(view: MountedEditorView, data: Transfer, at: number, plain: boolean): boolean {
  const input: Input = { type: "paste", at, data, plain }
  const { clipboard } = view.options
  if (!clipboard?.refused) return view.handle(input)
  if (!view.guarded(0) && view.handle(input)) return true
  clipboard.refused()
  return true
}

/** Pastes from the clipboard. The program that owns it may take its time, so the answer can come after more typing: it still
 * goes where the caret was when the user asked, in the order they asked. */
export class Pastes {
  private readonly view: MountedEditorView
  private caret: Selection | null = null
  private running = false
  constructor(view: MountedEditorView) {
    this.view = view
  }
  start(plain: boolean): boolean {
    const view = this.view, source = view.options.clipboard
    if (view.options.readOnly) return false
    if (!source?.read) {
      const text = view.host.readText()
      const data = view.clipboard?.text === text ? view.clipboard : { text, files: [] }
      return this.put(data, plain)
    }
    source.read(() => view.host.readText(), this.wait(plain))
    return true
  }
  put(data: Transfer, plain = false) {
    const { state, targets } = this.view
    if (!targets.waiting.length) return place(this.view, data, bounds(state.doc, state.selection)[0], plain)
    this.wait(plain)(data)
    return true
  }
  wait(plain: boolean, dropAt?: number) {
    const { state, targets } = this.view, { waiting } = targets
    const entry = targets.paste(state, plain, dropAt)
    return (data: Transfer | null) => {
      const i = waiting.indexOf(entry)
      if (i < 0) return
      if (data) entry.data = data
      else waiting.splice(i, 1)
      this.run()
    }
  }

  run() {
    const view = this.view, { waiting } = view.targets
    if (this.running) return
    this.running = true
    try {
      while (!view.destroyed && !view.composing && waiting[0]?.data) {
        const entry = waiting.shift()!
        const { at, plain, data, drop } = entry
        if (!at) {
          view.options.clipboard?.refused?.()
          continue
        }
        const pos = bounds(view.state.doc, at)[0]
        if (drop) {
          if (!view.handle({ type: "drop", at: pos, data: data! })) view.options.clipboard?.refused?.()
          continue
        }
        const now = view.state.selection
        if (!equalSelection(at, now)) {
          if (!view.select(at) || !equalSelection(at, view.state.selection)) {
            view.options.clipboard?.refused?.()
            continue
          }
          this.caret = now
        }
        view.targets.placing = entry
        try {
          place(view, data!, pos, plain)
        } finally {
          view.targets.placing = null
        }
        if (this.caret) view.select(this.caret)
        this.caret = null
      }
    } finally {
      this.running = false
    }
  }
  changed(change: Change) {
    if (!this.caret || !change.steps.length) return
    this.caret = this.caret.type === "all" && change.meta.origin !== "remote"
      ? near(change.doc, change.doc.contentSize) : follow(this.caret, change)
  }
}
