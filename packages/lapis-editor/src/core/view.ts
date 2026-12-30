import { tryDispatch } from "../api/structure.ts"
import { View, a11y, cls, type Child } from "@lapisui/core"
import { defer, effect, signal, untracked } from "@lapisui/core/signals"
import type { Change, EditorOptions, EditorView, Input, Transfer } from "../api/index.ts"
import type { EditorHost, Platform, Point, EditorSurfaceBindings, SurfaceBatch, SurfaceSelection } from "./surface.ts"
import { DocView } from "./tree.ts"
import { EditorSession, defaults } from "./session.ts"
import { tree } from "./model.ts"
import { Echo, intermediate } from "./echo.ts"
import { intent, encode, moveTarget, targetOf } from "./input.ts"
import { Pastes } from "./paste.ts"
export { encode }

function same(a: SurfaceSelection | null, b: SurfaceSelection) {
  if (!a) return false
  if ("node" in b) return "node" in a && a.node === b.node
  return (
    "head" in a &&
    a.head.leaf === b.head.leaf &&
    a.head.offset === b.head.offset &&
    a.anchor.leaf === b.anchor.leaf &&
    a.anchor.offset === b.anchor.offset
  )
}
// The single editor view. The platform maps the editable host onto the
// native surface session or onto the DOM; the kernel above it is shared.
export class MountedEditorView extends EditorSession<Child> {
  readonly platform: Platform
  readonly host: EditorHost
  readonly surface: EditorSurfaceBindings
  readonly docView: DocView
  readonly dom: Child
  readonly pairs: readonly { left: string; right: string }[]
  private readonly echo = new Echo()
  private readonly revision = signal(0)
  private readonly detach: () => void
  private readonly attached: (view: EditorView | null) => void
  private mounted = false
  isMounted() {
    return this.mounted
  }
  private rev = 0
  private sent: SurfaceSelection | null = null
  /** The document may have moved the selection since it was last sent. */
  private led = false
  sentSelection() {
    return this.sent
  }
  private dirty = true
  private syncing = false
  private scrollPending = false
  /** The caret in the text of a composition: the document does not have that text yet. */
  private marked: Point | null = null
  private batchLeaves: number[] = []
  composingLeaves(): ReadonlySet<number> {
    const out = new Set<number>()
    if (this.marked) out.add(this.marked.leaf)
    for (const id of this.batchLeaves) out.add(id)
    this.echo.pinnedLeaves(out)
    return out
  }
  /** The page is about to scroll to the caret. */
  get following() {
    return this.scrollPending
  }
  private viewport = 0
  private deferred = false
  private accepted = true
  /** While intents are replayed: the changes they have made. */
  private replayed: Change[] | null = null
  consumed = false
  clipboard: Transfer | null = null
  readonly pastes = new Pastes(this)
  constructor(options: EditorOptions<Child>, attached: (view: EditorView | null) => void, platform: Platform) {
    super(options)
    this.platform = platform
    this.attached = attached
    this.pairs = options.pairs ?? defaults
    const keymap: { key: string; mods: number; local: boolean }[] = []
    for (const mods of [2, 8, 3, 9])
      for (const key of ["a", "b", "i", "k", "z", "y", "c", "x", "v", "\u0060"])
        keymap.push({ key, mods, local: false })
    keymap.push(
      { key: "Enter", mods: 1, local: false },
      { key: "Enter", mods: 2, local: false },
      { key: "Enter", mods: 8, local: false },
    )
    const host = platform.create({
      ssot: true, pairs: this.pairs.map(p => ({ open: p.left, close: p.right })), keymap, readOnly: !!options.readOnly,
      ...(options.hintShown ? { hintShown: options.hintShown } : {}),
    })
    this.host = host
    this.surface = {
      editable: platform.editable(host),
      atomic: platform.atomic(host),
      interactive: platform.interactive(host),
      identity: (element, atom) => platform.identity(host, element, atom),
    }
    this.docView = new DocView(this)
    // The return value tells a DOM host whether to cancel the browser default.
    this.detach = host.listen(b => (this.consumed = tryDispatch(() => {
      this.receive(b)
      return this.consumed
    })))
    this.init()
    this.docView.update()
    this.dom = View({
      class: cls("outline-none"),
      use: element => {
        a11y({ role: "textbox", multiLine: true, readOnly: !!options.readOnly })(element)
        this.surface.editable(element)
        this.mounted = true
        effect(() => {
          this.revision.value
          untracked(() => this.sync())
        })
        defer(() => this.destroy())
        this.attached(this)
      },
      children: this.docView.content(),
    })
  }
  override setViewport(scrollTop: number, viewportHeight: number) {
    if (this.destroyed) return
    // A window that gets shorter (or an on-screen keyboard) must not cover the line being written.
    const was = this.viewport
    this.viewport = viewportHeight
    if (this.mounted && viewportHeight < was && this.hasFocus()) {
      const s = this.state.selection
      const r = s.type === "text" ? this.host.caretRect(this.docView.pointAtPos(s.head)) : null
      this.scrollPending ||= !!r && r.y + r.height > scrollTop && r.y < scrollTop + was
    }
    this.docView.setViewport(scrollTop, viewportHeight)
    this.dirty = true
    this.schedule()
  }
  get stats() {
    return this.docView.stats
  }
  override bindKey(key: string, mods: number, local: boolean) {
    this.host.bindKey(key, mods, local)
  }
  setComposition(active: boolean) {
    this.composition(active)
  }
  get control() {
    return this.surface.interactive
  }
  finishComposition() {
    this.host.flush()
    if (!this.composing) return true
    this.host.composition.commit()
    this.host.flush()
    return !this.composing && this.accepted
  }
  protected changed(change: Change) {
    this.replayed?.push(change)
    this.pastes.changed(change)
    this.led ||= !this.deferred
    // Follow the caret when an edit moves it (Enter, undo, a moved block), but not when a remote or
    // background edit such as ticking a box leaves it where it was.
    const { origin } = change.meta, was = change.before.selection, now = change.selection
    this.scrollPending ||= this.deferred || origin === "typing" || origin === "composition" || origin === "undo" || origin === "redo" ||
      (origin !== "remote" && change.steps.length > 0 && was.type === "text" && now.type === "text" &&
        change.mapping.map(was.head, -1) !== now.head)
    const blocks = this.stats.blocks
    this.docView.update(change)
    this.echo.moved(change)
    this.dirty ||= this.stats.blocks !== blocks || change.steps.length > 0
    this.host.setHistory(this.state.undoDepth > 0, this.state.redoDepth > 0)
  }
  protected override shown() {
    this.schedule()
  }
  private redrawing = false
  /** Leaves went away, or blocks came, left or moved. In a batch the surface may ask to commit before the page has them so:
   *  it does so again when the batch is over, and until then it may name leaves that are gone. */
  redrawn() {
    if (this.redrawing || !this.mounted) return
    this.redrawing = true
    queueMicrotask(() => {
      this.redrawing = false
      if (this.destroyed) return
      this.dirty = true
      if (!this.composing) this.sync()
    })
  }
  onLeafMounted() {
    if (!this.destroyed && this.mounted && !this.docView.hasPendingRefs()) {
      this.dirty = true
      this.schedule()
    }
  }
  private schedule() {
    if (this.mounted && !this.deferred && !this.syncing) this.revision.value = this.revision.peek() + 1
  }
  refresh() {
    if (this.destroyed || this.composing) return
    this.docView.update(undefined, true)
    this.dirty = true
    this.schedule()
  }
  private sync() {
    if (this.destroyed || this.deferred || this.syncing || this.docView.hasPendingRefs()) return
    this.syncing = true
    let polled = this.led, again = false
    try {
      if (this.dirty || this.composing) {
        for (let retry = 0; !this.host.commit(this.rev); retry++) {
          if (retry === 2) return
          this.host.flush()
          polled = true
          if (this.destroyed) return
        }
        if (!this.redrawing) this.docView.acknowledgeCommit()
        // A resumed history: the platform menu offers Undo before the first change.
        if (this.options.resume) this.host.setHistory(this.state.undoDepth > 0, this.state.redoDepth > 0)
        this.dirty = false
      }
      if (this.scrollPending) {
        this.scrollPending = false
        if (this.composing && this.marked) this.host.scrollIntoView(this.marked)
        else this.scrollIntoView()
      }
      if (this.composing) return
      if (!polled) {
        // A press or a drag that has not come here yet is newer than the selection of a document that nothing has changed.
        this.host.flush()
        if (this.destroyed || this.composing || this.docView.hasPendingRefs()) return
        again = this.dirty
        if (again) return
      }
      const selection = this.state.selection
      this.host.pairsEnabled(selection.type === "text" && !selection.blocks && !this.codeAt(selection.head))
      const candidate = this.docView.toSurface(selection)
      if (candidate && this.host.setSelection(this.rev, candidate)) {
        this.sent = candidate
        this.led = false
      }
    } finally {
      this.syncing = false
      if (again) this.schedule()
    }
  }
  private receive(batch: SurfaceBatch) {
    if (this.destroyed || batch.rev < this.rev) return
    this.rev = batch.rev
    const was = this.composing
    const { composing, selection } = batch
    this.marked = composing ? ("node" in selection ? { leaf: composing.leaf, offset: composing.to } : selection.head) : null
    this.batchLeaves = composing || was
      ? [...(composing ? [composing.leaf] : []), ...batch.mutations.map(m => m.leaf)]
      : []
    if (composing) {
      if (!was) this.docView.reveal(this.docView.posAtPoint({ leaf: composing.leaf, offset: 0 }), true)
      this.scrollPending ||= batch.mutations.length > 0
    }
    this.deferred = true
    try {
      const hasEdits = batch.mutations.length > 0
      this.dirty ||= hasEdits || was
      if (hasEdits && batch.intents.length) {
        this.consumed = this.replay(batch)
      } else {
        if (hasEdits || was || batch.composing || !same(this.sent, batch.selection))
          this.consumed = this.echo.receive(this, batch)
        if (was) this.accepted = this.consumed
        if (!this.composing && batch.intents.length) {
          this.consumed = this.replay(batch)
          if (was) this.accepted = this.consumed
        }
      }
    } finally {
      this.batchLeaves = []
      this.replayed = null
      this.deferred = false
      this.schedule()
      if (was && !this.composing) {
        this.settle()
        this.pastes.run()
      }
    }
  }
  private replay(batch: SurfaceBatch) {
    const rows = [...batch.mutations, ...batch.intents]
    if (rows.every(row => row.seq !== undefined)) rows.sort((a, b) => a.seq! - b.seq!)
    // Where the intents are about, before any of them changes the document. A local edit before one moves its leaf.
    let edited = false
    const targets = rows.map(row => ("kind" in row ? targetOf(this, row) : undefined))
    const changes: Change[] = (this.replayed = [])
    let remaining = batch.mutations.length
    let run: SurfaceBatch["mutations"] = []
    let consumed = false
    let afterIntent = false
    let shiftNextRun = false
    const flush = () => {
      if (!run.length) return
      const was = this.composing
      remaining -= run.length
      const part = remaining ? intermediate(batch, run) : { ...batch, mutations: run }
      consumed = this.echo.receive(this, part, shiftNextRun)
      if (was) this.accepted = consumed
      edited = true
      run = []
      shiftNextRun = false
    }
    for (const [i, row] of rows.entries()) {
      if ("kind" in row) {
        flush()
        if (!this.composing) {
          // Later ranges still refer to the host mirror before this batch.
          let target = targets[i]
          if (edited && target !== undefined) target = afterIntent ? null : targetOf(this, row)
          else if (target) target = moveTarget(target, row, changes)
          consumed = intent(this, row, afterIntent, target)
          shiftNextRun ||= consumed
          afterIntent ||= consumed
        }
      } else run.push(row)
    }
    flush()
    return consumed
  }
  override handle(input: Input) {
    if (input.type === "text" || input.type === "paste") return this.guarded(0) || super.handle(input)
    if (input.type === "key" && (input.key === "Backspace" || input.key === "Delete" || input.key === "Enter"))
      return this.guarded(input.key === "Backspace" ? -1 : input.key === "Delete" ? 1 : 0) || super.handle(input)
    return super.handle(input)
  }
  /** Keys do not change a block that is not shown, nor merge a neighbour with it. `direction`: what a deletion would reach. */
  guarded(direction: -1 | 0 | 1): boolean {
    const { selection } = this.state, doc = tree(this.state.doc)
    if (selection.type === "all" || selection.blocks || (selection.type === "text" && selection.anchor !== selection.head)) return false
    const at = selection.type === "node" ? selection.anchor : selection.head
    if (this.docView.brokenAt(at)) return true
    if (!direction || selection.type !== "text") return false
    const i = doc.locate(at), next = i + direction
    const edge = direction < 0 ? doc.offset(i) + 1 : doc.offset(i) + doc.child(i).nodeSize - 1
    if (at !== edge || next < 0 || next >= doc.childCount || !this.docView.brokenAt(doc.offset(next))) return false
    this.select({ type: "node", anchor: doc.offset(next) })
    return true
  }
  press(key: string, shift = false) {
    if (this.composing && !this.finishComposition()) return false
    if (key === "v" && !this.options.clipboard?.read && !this.host.readText()) return false
    return intent(this, { kind: "key", key, code: "", mods: shift ? 3 : 2 })
  }
  copy(cut = false) {
    if (this.composing && !this.finishComposition()) return false
    return this.handle({
      type: cut ? "cut" : "copy",
      write: copied => {
        const target = this.options.clipboard
        const data = target ? target.describe(copied) : copied
        if (target?.write) return target.write(data, text => this.host.writeText(text), cut)
        const written = this.host.writeText(data.text, encode(data))
        const remember = (ok: boolean) => {
          if (ok) this.clipboard = data
          return ok
        }
        return typeof written === "boolean" ? remember(written) : written.then(remember)
      },
    })
  }
  pasteTransfer(data: Transfer) {
    if (this.composing && !this.finishComposition()) return
    this.host.transfer("paste", encode(data))
  }
  focus() {
    if (!this.destroyed) this.host.focus()
  }
  hasFocus() {
    return !this.destroyed && this.host.hasFocus()
  }
  private origin(): [number, number] {
    const [x, y] = this.host.origin()
    if (x === undefined || y === undefined) throw new RangeError("missing surface origin")
    return [x, y]
  }
  coordsAtPos(pos: number) {
    const point = this.docView.textAt(pos)
    const node = point ? null : this.nodeRect(Math.max(0, Math.min(pos, this.state.doc.contentSize - 1)))
    if (node) return node
    const r = point && this.host.caretRect(point)
    if (!r && !this.mounted) throw new RangeError("no caret geometry")
    const [x, y] = this.origin()
    if (!r) return { left: x, top: y, right: x, bottom: y }
    return { left: r.x + x, top: r.y + y, right: r.x + x + r.width, bottom: r.y + y + r.height }
  }
  posAtCoords(x: number, y: number) {
    const [left, top] = this.origin()
    const hit = this.host.hitTest(x - left, y - top)
    return hit === null
      ? null
      : this.docView.posAtPoint(typeof hit === "number" ? { leaf: hit, offset: 0 } : hit)
  }
  nodeRect(pos: number) {
    return this.mounted ? this.docView.nodeRect(pos) : null
  }
  override get rendered() {
    return this.docView.rendered()
  }
  override selectionVisible(visible: boolean) {
    if (!this.destroyed) this.host.selectionVisible(visible)
  }
  scrollIntoView() {
    const s = this.state.selection
    if (!this.mounted || s.type !== "text") return
    if (this.syncing) return this.host.scrollIntoView(this.docView.pointAtPos(s.head))
    // Text that is drawn anew has no element until the event is over: the scroll waits for it with the rest of the sync.
    if (this.docView.reveal(s.head)) this.dirty = true
    this.scrollPending = true
    this.schedule()
  }
  override destroy() {
    if (this.destroyed) return
    const errors: unknown[] = []
    const run = (fn: () => void) => { try { fn() } catch (error) { errors.push(error) } }
    run(() => this.detach())
    run(() => this.docView.destroy())
    run(() => super.destroy())
    if (this.mounted) {
      this.mounted = false
      run(() => this.attached(null))
    }
    if (errors.length === 1) throw errors[0]
    if (errors.length > 1) throw new AggregateError(errors, "Editor destroy failed")
  }
}
