import type { Attachment } from "@lapisui/core"
import { batch } from "@lapisui/core/signals"
import { hardBreak, isCode, leafText, markKeys } from "../extensions/shortcuts.ts"
import { defaultBlockType, itemAt, tableDepth, exitBlock, tryDispatch } from "../api/structure.ts"
import type {
  Change,
  Command,
  EditorOptions,
  EditorView,
  Input,
  NodeJSON,
  Rect,
  Selection,
  Transaction,
  Transfer,
} from "../api/index.ts"
import { dropSelected, openSelected, selected, sliceSelected } from "../api/selected.ts"
import { cellRange, clipboardGrid, fillCells, flatten, moveCell } from "../api/table.ts"
import { commands, indent, outdent } from "./commands.ts"
import { Builder, EditorState } from "./state.ts"
import { bounds, closed, cursor, near } from "./transform.ts"
import { canFill, Targets } from "./target.ts"
import { requiredAt, requireValid, textblock } from "./model.ts"

const markKeyMap = new Map<string, Command>(Object.keys(markKeys).map(k => [k, markKeys[k]!]))

export function equalSelection(a: Selection, b: Selection) {
  if (a.type === "all" || b.type === "all") return a.type === b.type
  return equalCaret(a, b) && (a.blocks ?? []).join() === (b.blocks ?? []).join()
}
/** The same place for the caret. A host knows nothing of selected blocks. */
export function equalCaret(a: Selection, b: Selection) {
  if (a.type === "all") return b.type === "all"
  if (a.type === "node") return b.type === "node" && a.anchor === b.anchor
  return b.type === "text" && a.anchor === b.anchor && a.head === b.head
}
export const defaults = [
  { left: "“", right: "”" },
  { left: "「", right: "」" },
]
/** How long a cut waits for the clipboard: a text that goes away later than that would be a surprise. */
const patience = 5000
export abstract class EditorSession<C> implements EditorView {
  readonly options: EditorOptions<C>
  abstract readonly control: Attachment
  state: EditorState
  composing = false
  destroyed = false
  private busy = false
  private readonly pending: Command[] = []
  readonly targets = new Targets()
  constructor(options: EditorOptions<C>) {
    this.options = options
    const { resume } = options
    this.state = resume instanceof EditorState && resume.schema === options.schema && resume.doc.eq(options.doc)
      ? resume : new EditorState(options.schema, options.doc, options.now, options.selection)
    const keys = new Set<string>()
    for (const plugin of options.plugins ?? []) {
      requireValid(!keys.has(plugin.key), "duplicate plugin " + plugin.key)
      keys.add(plugin.key)
    }
  }
  /** Something failed that must not take the document with it. `type`: the block. The log has no text of the document. */
  report(error: unknown, type?: string) {
    const { onError } = this.options
    if (onError) return onError(error, type)
    // The messages of these are of the engine and the editor. Others, as a formula's, may quote what was written.
    const own = error instanceof RangeError || error instanceof TypeError
    console.error("editor: " + (own ? error.name + ": " + error.message : error instanceof Error ? error.name : "error") + (type ? " in " + type : ""))
  }
  init() {
    for (const p of this.options.plugins ?? []) p.init?.(this.state)
  }
  protected composition(active: boolean) {
    if (active === this.composing) return
    this.composing = active
    for (const p of this.options.plugins ?? []) p.composition?.(this, active)
  }
  readonly dispatch = (tr: Transaction): boolean => tryDispatch(() => this.applyTransaction(tr))
  private applyTransaction(tr: Transaction): boolean {
    if (
      this.destroyed ||
      this.busy ||
      this.composing ||
      !(tr instanceof Builder) ||
      tr.failed ||
      tr.before !== this.state ||
      tr.before.revision !== this.state.revision ||
      (this.options.readOnly && (tr.steps.length || tr.storedMarks !== this.state.storedMarks))
    )
      return false
    this.busy = true
    try {
      const change = tr.seal()
      for (const p of this.options.plugins ?? [])
        if (p.filterTransaction && !p.filterTransaction(change)) return false
      if (this.destroyed) return false
      this.state = this.state.next(tr)
      // The change is made now. Whoever follows it and fails must not have it reported as refused: the caller would try
      // the next way to do it, and the document would get it twice.
      const follow = (run: () => void) => {
        try {
          run()
        } catch (error) {
          this.report(error)
        }
      }
      follow(() => this.targets.changed(tr))
      // What the plugins set is followed only when the view shows the new document: places are measured in what is drawn.
      follow(() => batch(() => {
        for (const p of this.options.plugins ?? []) follow(() => p.applied?.(change, this.state))
        follow(() => this.changed(change))
      }))
      follow(() => this.shown())
      return true
    } finally {
      this.busy = false
      while (this.pending.length) this.run(this.pending.shift()!)
    }
  }
  run(cmd: Command): boolean {
    if (this.destroyed) return false
    if (this.busy) {
      this.pending.push(cmd)
      return true
    }
    if (this.composing && !this.finishComposition()) return false
    if (this.destroyed) return false
    return tryDispatch(() => cmd(this.state, this.dispatch))
  }
  protected abstract changed(change: Change): void
  /** The elements of the change are in place, unless an outer batch holds them back. */
  protected shown() {}
  abstract finishComposition(): boolean
  abstract focus(): void
  abstract hasFocus(): boolean
  abstract coordsAtPos(pos: number): Rect
  abstract posAtCoords(x: number, y: number): number | null
  setViewport(_scrollTop: number, _viewportHeight: number) {}
  bindKey(_key: string, _mods: number, _local: boolean) {}
  get rendered() {
    return { from: 0, to: this.state.doc.contentSize }
  }
  abstract nodeRect(pos: number): Rect | null
  selectionVisible(_visible: boolean) {}
  abstract scrollIntoView(): void
  abstract press(key: string, shift?: boolean): boolean
  abstract refresh(): void
  destroy() {
    if (this.destroyed) return
    this.destroyed = true
    this.pending.length = 0
    this.targets.waiting.length = 0
    this.targets.cut = null
    const errors: unknown[] = []
    for (const p of this.options.plugins ?? []) {
      try { p.destroy?.() } catch (error) { errors.push(error) }
    }
    if (errors.length === 1) throw errors[0]
    if (errors.length > 1) throw new AggregateError(errors, "Editor plugin cleanup failed")
  }
  select(sel: Selection) {
    if (this.destroyed) return false
    if (!this.busy && this.composing && !this.finishComposition()) return false
    return tryDispatch(() => this.dispatch(this.state.tr({ origin: "command", time: this.options.now() }).setSelection(sel)))
  }
  codeAt(pos: number) {
    return isCode(this.state, pos)
  }
  handle(input: Input): boolean {
    return tryDispatch(() => this.handleInput(input))
  }
  private handleInput(input: Input): boolean {
    if (this.destroyed || this.composing) return false
    if (input.type === "key" && (input.key === "Backspace" || input.key === "Delete") && selected(this.state).type !== "text")
      return this.drop(this.state.selection)
    for (const p of this.options.plugins ?? []) if (p.handleInput?.(this, input)) return true
    if (input.type === "key") return this.key(input.key, input.modifiers)
    if (input.type === "copy" || input.type === "cut") {
      const cut = input.type === "cut", data = cut && this.options.readOnly ? null : sliceSelected(this.state)
      if (!data?.slice) return false
      if (!cut) {
        input.write(data)
        return true
      }
      const { targets } = this, time = this.options.now()
      targets.cut = { at: this.state.selection, holds: data.slice, written: false }
      const entry = targets.cut
      const done = (ok: boolean) => {
        if (targets.cut !== entry) return
        entry.written = ok
        if (!ok || this.options.now() - time > patience) targets.cut = null
        this.settle()
      }
      try {
        const written = input.write(data)
        if (written && typeof written !== "boolean") written.then(done, () => done(false))
        else done(written !== false)
      } catch (error) {
        done(false)
        throw error
      }
      return true
    }
    if (input.type === "text") return this.text(input.from, input.to, input.text, input.committedIME)
    if (input.type === "paste" || input.type === "drop")
      return this.paste(input.plain ? { text: input.data.text, files: [] } : input.data, input.at, input.type === "drop")
    return false
  }
  /** Take away what is selected there. */
  private drop(selection: Selection): boolean {
    return tryDispatch(() => {
      const now = this.state.selection
      const tr = this.state.tr({ origin: "command", time: this.options.now(), closeHistory: true })
      if (equalSelection(now, selection)) dropSelected(tr)
      else {
        dropSelected(tr.setSelection(selection))
        tr.setSelection(tr.mapping.mapSelection(now))
      }
      return tr.steps.length > 0 && this.dispatch(tr)
    })
  }
  /** A cut whose copy got to the clipboard takes its text away, unless that has become another one since. */
  settle() {
    const { cut } = this.targets
    if (!cut?.written || this.composing || this.busy || this.destroyed) return
    this.targets.cut = null
    if (cut.at) this.drop(cut.at)
  }
  private text(from: number, to: number, text: string, ime: boolean) {
    const { selection, doc } = this.state
    const tr = this.state.tr({ origin: ime ? "composition" : "typing", time: this.options.now() })
    const [a, b] = bounds(doc, selection)
    const pairs = this.options.pairs ?? defaults
    try {
      if (a === from && b === to && selected(this.state).type !== "text") {
        // Blocks with others between them have no one place for it. What is written there must not go to one of them unseen.
        return !openSelected(tr, text) || this.dispatch(tr)
      }
      // Brackets are for what is typed at the selection, not for a text that the system puts somewhere else.
      if (a === from && b === to && !this.codeAt(from) && selection.type === "text") {
        for (const { left, right } of pairs) {
          if (
            text === right &&
            from === to &&
            from + right.length <= doc.contentSize &&
            doc.textBetween(from, from + right.length, "", () => "") === right
          )
            return this.select(cursor(from + right.length))
          if (text === left) {
            if (from === to) tr.insertText(left + right, from, from).setSelection(cursor(from + left.length))
            else {
              tr.insertText(right, to, to).insertText(left, from, from)
              tr.setSelection(cursor(selection.anchor + left.length, selection.head + left.length))
            }
            return this.dispatch(tr)
          }
        }
      }
      if (a === from && b === to) tr.insertText(text)
      else tr.setSelection(cursor(from, to)).insertText(text)
      return this.dispatch(tr)
    } catch (e) {
      if (e instanceof RangeError) return false
      throw e
    }
  }
  /** To an end of the document: of all of it, also when only a part is rendered. */
  private toEdge(edge: number, extend: boolean) {
    const { doc, selection } = this.state
    if (!extend) return this.select(near(doc, edge))
    if (selection.type === "all") return true
    // A text selection ends in text: the first from an atom at the end, and the one that keeps a selected atom inside.
    const inText = (pos: number) => {
      while (pos >= 0 && pos <= doc.contentSize && !textblock(doc.resolve(pos).parent)) pos += edge ? -1 : 1
      return pos >= 0 && pos <= doc.contentSize ? pos : null
    }
    const from = selection.type === "text" ? selection.anchor : inText(selection.anchor + (edge ? 0 : doc.nodeAt(selection.anchor)?.nodeSize ?? 0))
    const to = inText(edge)
    return from !== null && to !== null && this.select(cursor(from, to))
  }
  private key(key: string, mods: readonly string[]) {
    const shift = mods.includes("Shift"),
      mod = mods.includes("Mod") || mods.includes("Control") || mods.includes("Meta")
    const { doc, selection } = this.state
    const [a, b] = bounds(doc, selection)
    if (mod) {
      const k = key.toLowerCase()
      if (key === "Enter") return this.run(exitBlock)
      if (k === "z") return this.run(shift ? commands.redo : commands.undo)
      if (k === "y" && !shift) return this.run(commands.redo)
      if (k === "a") return this.run(commands.selectAll)
      const edge = key === "Home" || (key === "ArrowUp" && mods.includes("Meta")) ? 0 :
        key === "End" || (key === "ArrowDown" && mods.includes("Meta")) ? doc.contentSize : -1
      if (edge >= 0) return this.toEdge(edge, shift)
      const mark = markKeyMap.get("Mod-" + k)
      return mark !== undefined && this.run(mark)
    }
    if (key === "Tab") {
      const p = doc.resolve(a)
      if (tableDepth(p)) return this.run(moveCell(shift ? -1 : 1))
      if (p.parent.spec.code) return this.text(a, b, "  ", false)
      const d = itemAt(p)
      if (d && !p.index(d)) {
        const t = p.node(d).type
        this.run(shift ? commands.liftListItem(t) : commands.sinkListItem(t))
      } else this.run(shift ? outdent : indent)
      // Where a block cannot go, the key does nothing: it is not a character of the text.
      return true
    }
    if (key === "Enter") {
      if (shift && this.run(hardBreak)) return true
      return this.run(commands.enter)
    }
    if (key === "Backspace" || key === "Delete") {
      if (a === b && !this.codeAt(a))
        for (const { left, right } of this.options.pairs ?? defaults) {
          const from = a - left.length,
            to = a + right.length
          if (from >= 0 && to <= doc.contentSize && doc.textBetween(from, to, "", () => "") === left + right)
            return this.dispatch(
              this.state.tr({ origin: "typing", time: this.options.now() }).delete(from, to),
            )
        }
      return this.run(key === "Backspace" ? commands.backspace : commands.deleteForward)
    }
    return false
  }
  private paste(data: Transfer, at: number, drop: boolean) {
    const { schema } = this.state
    const begin = () => this.state.tr({ origin: "paste", time: this.options.now() })
    // Over blocks or cells the place is made first, and the rest is a paste at a caret.
    const create = () => {
      const tr = begin()
      if (drop) tr.setSelection(near(tr.doc, at))
      else openSelected(tr)
      return tr
    }
    const made = begin()
    if (!drop && !openSelected(made)) return false
    const { doc } = made, start = drop ? at : bounds(doc, made.selection)[0]
    const code = isCode({ doc, storedMarks: made.storedMarks, schema }, start)
    // Text out of one cell comes within the table around it, open at both ends: that is text, not cells.
    const inside = data.slice && !code && tableDepth(doc.resolve(start)), waiting = this.targets.placing
    if (data.slice && !code && (inside || (waiting?.changed && waiting.table))) {
      try {
        const cells = !drop && !data.slice.openStart && !data.slice.openEnd ? clipboardGrid(schema, data.slice.content) : null
        if (cells) {
          const tr = begin()
          return fillCells(tr, cells, waiting?.changed ? r => canFill(waiting, tr.doc, r) : undefined) && this.dispatch(tr)
        }
        if (inside) return this.dispatch(create().replaceSelection(closed(flatten(schema, data.slice))))
      } catch (e) {
        if (!(e instanceof RangeError || e instanceof TypeError)) throw e
      }
    }
    if (data.slice && !code && !inside) {
      let transaction: Builder | undefined
      try {
        for (const n of data.slice.content) schema.fromJSON(n)
        transaction = create().replaceSelection(data.slice)
      } catch (e) {
        if (!(e instanceof RangeError || e instanceof TypeError)) throw e
      }
      if (transaction) return this.dispatch(transaction)
    }
    const text = (data.markdown ?? data.text).replace(/\r\n?/g, "\n")
    if (!text) return false
    const tr = create()
    try {
      if (code) tr.insertText(text)
      else {
        const lines = text.split("\n")
        const parent = doc.resolve(start).parent
        if (lines.length > 1 && parent.spec.isolating && schema.spec.nodes.some(n => n.name === "hard_break")) {
          const inline: NodeJSON[] = []
          for (const [i, line] of lines.entries()) {
            if (i > 0) inline.push({ type: "hard_break" })
            if (line) inline.push(schema.text(line).toJSON())
          }
          tr.replaceSelection(closed(inline))
        } else {
          const content = lines.map(line =>
            schema.node(defaultBlockType(schema), {}, line ? [schema.text(line)] : []).toJSON(),
          )
          if (lines.length === 1 && textblock(parent))
            tr.replaceSelection(closed(requiredAt(content, 0).content ?? []))
          else tr.replaceSelection({ content, openStart: 1, openEnd: 1 })
        }
      }
    } catch (e) {
      if (e instanceof RangeError) return false
      throw e
    }
    return this.dispatch(tr)
  }
  moveSelection(at: number) {
    const { doc, selection } = this.state
    const [a, b] = bounds(doc, selection)
    // A rectangle of cells is not the text from its first to its last.
    if (a === b || (at >= a && at <= b) || cellRange(this.state)) return false
    const slice = doc.slice(a, b)
    try {
      const tr = this.state.tr({ origin: "paste", time: this.options.now() }).delete(a, b)
      tr.setSelection(near(tr.doc, tr.mapping.map(at, 1)))
      // As for a paste: a cell takes the text of blocks.
      const cell = tableDepth(tr.doc.resolve(bounds(tr.doc, tr.selection)[0]))
      const content = cell ? closed(flatten(this.state.schema, slice)) : slice
      if (!content.content.length) return false
      tr.replaceSelection(content)
      return this.dispatch(tr)
    } catch (e) {
      if (e instanceof RangeError) return false
      throw e
    }
  }
}
