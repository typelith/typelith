import type { Attachment, Child, RenderTarget } from "@lapisui/core"
import { jsx } from "@lapisui/core/jsx-runtime"
import { defer } from "@lapisui/core/signals"
import { latinKey } from "../core/input.ts"
import type { Node } from "../api/index.ts"
import type { EditorHost, Intent, Platform, Point, Role, SurfaceBatch, SurfaceSelection, TransferItem } from "../core/surface.ts"

// The DOM EditableSurface. The browser reports keys, beforeinput, IME,
// clipboard, drag and selection on a contenteditable root; every edit goes to
// the shared kernel as an intent and the kernel's DocView renders the result.
// Only uncommitted IME preedit touches the DOM directly, and it is reverted
// before the commit is applied.
type Composition = { leaf: number; from: number; to: number; start: SurfaceSelection; across: [Point, Point] | null; data: string; watch: MutationObserver; seen: MutationRecord[] }
const style = "[data-lapis-editor]{white-space:pre-wrap;overflow-wrap:break-word}" +
  "[data-lapis-editor] [data-leaf]:last-child:not([contenteditable])::after{content:'\\feff'}" +
  "[data-selection-hidden]{caret-color:transparent}[data-selection-hidden] ::selection{background:transparent}"
const isText = (n: globalThis.Node): n is Text => n.nodeType === 3
function texts(el: globalThis.Node): Text[] {
  const out: Text[] = []
  for (let n = el.firstChild; n; n = n.nextSibling) isText(n) ? out.push(n) : out.push(...texts(n))
  return out
}

class DomHost implements EditorHost {
  private root: HTMLElement | null = null
  private readonly listeners = new Set<(batch: SurfaceBatch) => boolean | void>()
  private readonly ids = new Map<number, Element>()
  private readonly idOf = new WeakMap<Element, number>()
  private next = 1
  private limit = 256
  private rev = 0
  private sent: SurfaceSelection | null = null
  private applied: unknown[] = []
  private ime: Composition | null = null
  private clip: DataTransfer | null = null
  private moving = false
  readonly readOnly: boolean
  constructor(readOnly: boolean) {
    this.readOnly = readOnly
  }
  listen(receive: (batch: SurfaceBatch) => boolean | void) {
    this.listeners.add(receive)
    return () => void this.listeners.delete(receive)
  }
  private emit(part: Partial<SurfaceBatch>): boolean {
    const batch: SurfaceBatch = { rev: ++this.rev, mutations: [], composing: null, intents: [], selection: this.read(), ...part }
    let consumed = false
    for (const fn of [...this.listeners]) consumed = fn(batch) === true || consumed
    return consumed
  }
  identity(element: Element) {
    let id = this.idOf.get(element)
    if (!id) {
      id = this.next++
      this.idOf.set(element, id)
      element.setAttribute("data-leaf", "")
    }
    this.ids.set(id, element)
    // Rebuilt blocks retire their elements. Sweep after the render that
    // created them (refs can run before insertion), amortised O(1).
    if (this.ids.size > this.limit) {
      this.limit = Infinity
      queueMicrotask(() => {
        for (const [key, el] of this.ids) if (!el.isConnected) this.ids.delete(key)
        this.limit = Math.max(256, 2 * this.ids.size)
      })
    }
    return id
  }
  private leafOf(n: globalThis.Node | null): Element | null {
    for (; n && n !== this.root; n = n.parentNode) if (n.nodeType === 1 && this.idOf.has(n as Element)) return n as Element
    return null
  }
  // DOM point → leaf point. A point between leaves snaps to the next leaf start.
  private point(node: globalThis.Node, offset: number): Point | null {
    const boundary = document.createRange()
    boundary.setStart(node, offset)
    const leaf = this.leafOf(node)
    if (leaf && leaf.getAttribute("contenteditable") !== "false") {
      let at = 0
      for (const t of texts(leaf)) at += t === node ? offset : boundary.comparePoint(t, t.length) <= 0 ? t.length : 0
      return { leaf: this.idOf.get(leaf)!, offset: at }
    }
    const all = Array.from(this.root?.querySelectorAll("[data-leaf]:not([contenteditable=false])") ?? [])
    const after = all.find(el => boundary.comparePoint(el, 0) >= 0)
    if (after) return { leaf: this.idOf.get(after)!, offset: 0 }
    const last = all[all.length - 1]
    return last ? { leaf: this.idOf.get(last)!, offset: this.size(last) } : null
  }
  private size(el: Element) {
    return texts(el).reduce((n, t) => n + t.length, 0)
  }
  // Leaf point → DOM point.
  private dom(p: Point): [globalThis.Node, number] | null {
    const el = this.ids.get(p.leaf)
    if (!el?.isConnected) return null
    let left = p.offset
    for (const t of texts(el)) {
      if (left <= t.length) return [t, left]
      left -= t.length
    }
    return [el, el.childNodes.length]
  }
  private read(): SurfaceSelection {
    const s = this.root?.ownerDocument.getSelection()
    const fallback = () => {
      const first = this.root?.querySelector("[data-leaf]:not([contenteditable=false])")
      const p = { leaf: first ? this.idOf.get(first)! : 0, offset: 0 }
      return this.sent ?? { anchor: p, head: p }
    }
    if (!s?.anchorNode || !s.focusNode || !this.root?.contains(s.anchorNode)) return fallback()
    if (this.key(s).every((v, i) => v === this.applied[i])) return this.sent ?? fallback()
    const one = s.rangeCount ? s.getRangeAt(0) : null
    const atom = one && one.startContainer === one.endContainer && one.endOffset - one.startOffset === 1
      ? one.startContainer.childNodes[one.startOffset] : null
    if (atom?.nodeType === 1 && this.idOf.has(atom as Element) && (atom as Element).getAttribute("contenteditable") === "false")
      return { node: this.idOf.get(atom as Element)! }
    const anchor = this.point(s.anchorNode, s.anchorOffset), head = this.point(s.focusNode, s.focusOffset)
    return anchor && head ? { anchor, head } : fallback()
  }
  private key(s: Selection) {
    return [s.anchorNode, s.anchorOffset, s.focusNode, s.focusOffset]
  }
  commit() {
    return true
  }
  setSelection(_rev: number, sel: SurfaceSelection) {
    this.sent = sel
    this.apply()
    return true
  }
  private apply() {
    const s = this.root?.ownerDocument.getSelection(), sel = this.sent
    if (!s || !sel || !this.hasFocus() || this.ime) return
    if ("node" in sel) {
      const el = this.ids.get(sel.node)
      if (!el?.isConnected) return
      const range = document.createRange()
      range.selectNode(el)
      s.removeAllRanges()
      s.addRange(range)
    } else {
      const a = this.dom(sel.anchor), h = this.dom(sel.head)
      if (!a || !h) return
      // At the end of a wrapped line the same point is also the start of the next one, and setting it goes there.
      const now = this.key(s)
      if (![...a, ...h].every((v, i) => v === now[i])) s.setBaseAndExtent(a[0], a[1], h[0], h[1])
    }
    this.applied = this.key(s)
  }
  scrollIntoView(p: Point) {
    const el = this.ids.get(p.leaf) as HTMLElement | undefined
    el?.scrollIntoView?.({ block: "nearest", inline: "nearest" })
  }
  focus() {
    this.root?.focus({ preventScroll: true })
  }
  hasFocus() {
    const active = this.root?.ownerDocument.activeElement
    return !!active && !!this.root?.contains(active)
  }
  readonly composition = { commit: () => this.finish(this.ime?.data ?? "") }
  private range(p: Point, q = p) {
    const a = this.dom(p), b = this.dom(q)
    if (!a || !b) return null
    const r = document.createRange()
    r.setStart(a[0], a[1])
    r.setEnd(b[0], b[1])
    return r
  }
  private local(r: DOMRect) {
    const [x, y] = this.origin()
    return { x: r.left - x, y: r.top - y, width: r.width, height: r.height }
  }
  caretRect(p: Point) {
    const r = this.range(p)
    if (!r) return null
    const rect = r.getClientRects()[0] ?? r.getBoundingClientRect()
    return this.local(rect.width || rect.height ? rect : this.ids.get(p.leaf)!.getBoundingClientRect())
  }
  leafRects(leaf: number, from: number, to: number) {
    const r = this.range({ leaf, offset: from }, { leaf, offset: to })
    return r ? Array.from(r.getClientRects(), rect => this.local(rect)) : []
  }
  hitTest(x: number, y: number): Point | number | null {
    const [left, top] = this.origin()
    const doc = this.root?.ownerDocument as (Document & { caretPositionFromPoint?(x: number, y: number): { offsetNode: globalThis.Node; offset: number } | null }) | undefined
    const pos = doc?.caretPositionFromPoint?.(x + left, y + top)
    const range = pos ? null : doc?.caretRangeFromPoint?.(x + left, y + top)
    const node = pos?.offsetNode ?? range?.startContainer
    if (!node || !this.root?.contains(node)) return null
    const leaf = this.leafOf(node)
    if (leaf?.getAttribute("contenteditable") === "false") return this.idOf.get(leaf)!
    return this.point(node, pos?.offset ?? range!.startOffset)
  }
  origin() {
    const r = this.root?.getBoundingClientRect()
    return [r?.left ?? 0, r?.top ?? 0]
  }
  flush() {}
  bindKey() {}
  setHistory() {}
  pairsEnabled() {}
  selectionVisible(visible: boolean) {
    this.root?.toggleAttribute("data-selection-hidden", !visible)
  }
  writeText(text: string, items: TransferItem[] = [{ mime: "text/plain", data: text }]): boolean | Promise<boolean> {
    try {
      if (this.clip) {
        for (const item of items) this.clip.setData(item.mime, item.data)
        return true
      }
      return navigator.clipboard?.writeText(text).then(() => true, () => false) ?? false
    } catch {
      return false
    }
  }
  readText() {
    return ""
  }
  transfer(kind: "paste" | "drop", items: TransferItem[]) {
    this.emit({ intents: [{ kind, items }] })
  }
  private finish(data: string) {
    const ime = this.ime
    if (!ime) return
    // Revert the browser's preedit DOM so Lapis owns every node again.
    const records = [...ime.seen, ...ime.watch.takeRecords()]
    ime.watch.disconnect()
    for (const m of records.reverse()) {
      if (m.type === "characterData") m.target.nodeValue = m.oldValue
      else {
        for (const n of Array.from(m.addedNodes)) n.parentNode?.removeChild(n)
        for (const n of Array.from(m.removedNodes)) m.target.insertBefore(n, m.nextSibling)
      }
    }
    this.ime = null
    const end = { leaf: ime.leaf, offset: ime.from + data.length }
    this.emit(data && ime.across
      ? { intents: [{ kind: "beforeinput", inputType: "insertCompositionText", data, range: ime.across }], selection: ime.start }
      : data
      ? { mutations: [{ leaf: ime.leaf, from: ime.from, to: ime.to, insert: data, composition: 1 }], selection: { anchor: end, head: end } }
      : { mutations: [{ leaf: ime.leaf, from: ime.from, to: ime.from, insert: "", composition: 1 }], selection: ime.start })
    this.apply()
  }
  /** What the browser is about to change. */
  private target(e: InputEvent): [Point, Point] | null {
    const r = e.getTargetRanges?.()[0]
    const a = r && this.point(r.startContainer, r.startOffset), b = r && this.point(r.endContainer, r.endOffset)
    if (!a || !b) return null
    const line = /^delete(Soft|Hard)Line(Backward|Forward)$/.exec(e.inputType)
    const s = this.root!.ownerDocument.getSelection(), node = s?.anchorNode, at = s?.anchorOffset ?? 0
    if (!line || !node || !s.isCollapsed || !s.modify) return [a, b]
    // Chrome says a range that goes on into the next line or paragraph, and then does not delete so much. Where the caret
    // would move to is right.
    const edge = (unit: string) => {
      s.modify("extend", line[2]!.toLowerCase(), unit)
      const moved = s.focusNode !== node || s.focusOffset !== at
      const to = moved && s.focusNode ? this.point(s.focusNode, s.focusOffset) : null
      s.collapse(node, at)
      return to
    }
    const caret = this.point(node, at), to = edge(line[1] === "Soft" ? "lineboundary" : "paragraphboundary")
    // Firefox does not know paragraphs here.
    if (!caret || (!to && line[1] === "Hard" && edge("lineboundary"))) return [a, b]
    return [caret, to ?? caret]
  }
  private items(data: DataTransfer | null): TransferItem[] {
    return Array.from(data?.types ?? [], mime => ({ mime, data: data!.getData(mime) })).filter(i => i.mime !== "Files")
  }
  private send(kind: "paste" | "drop", data: DataTransfer | null, extra: Partial<Intent> = {}) {
    const files = Array.from(data?.files ?? [])
    const items = this.items(data)
    if (!files.length) return this.emit({ intents: [{ kind, items, ...extra } as Intent] })
    const reading = Promise.all(files.map(async f => ({ name: f.name, mime: f.type, bytes: new Uint8Array(await f.arrayBuffer()) })))
    return this.emit({ intents: [{ kind, items, files: reading, ...extra } as Intent] })
  }
  attach(root: HTMLElement) {
    this.root = root
    const doc = root.ownerDocument
    root.setAttribute("data-lapis-editor", "")
    root.setAttribute("contenteditable", String(!this.readOnly))
    if (!root.hasAttribute("tabindex")) root.setAttribute("tabindex", "0")
    if (doc.head && !doc.getElementById("lapis-editor-style"))
      doc.head.appendChild(Object.assign(doc.createElement("style"), { id: "lapis-editor-style", textContent: style }))
    const mods = (e: KeyboardEvent | MouseEvent) => (e.shiftKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.altKey ? 4 : 0) | (e.metaKey ? 8 : 0)
    // Lapis delegates its handlers in the capture phase, so an application
    // shortcut that already ran and called preventDefault wins (as in PM).
    const own = (e: Event) => e.target === root && !e.defaultPrevented && !this.ime && !(e as KeyboardEvent).isComposing
    const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void, target: EventTarget = root) => {
      target.addEventListener(type, fn as EventListener)
      defer(() => target.removeEventListener(type, fn as EventListener))
    }
    on("keydown", e => {
      const m = mods(e)
      if (!own(e) || e.keyCode === 229 || (e.key.length === 1 && !(m & 10)) || ((m & 10) && /^[cxv]$/i.test(latinKey(e.key, e.code, m)))) return
      if (this.emit({ intents: [{ kind: "key", key: e.key, code: e.code, mods: m }] })) e.preventDefault()
    })
    on("beforeinput", e => {
      if (!own(e) || e.inputType === "insertCompositionText") return
      e.preventDefault()
      if (this.readOnly || /^(insertFromPaste|insertFromDrop|deleteByDrag)/.test(e.inputType)) return
      const range = this.target(e)
      const data = e.data ?? (e.dataTransfer?.types.includes("text/plain") ? e.dataTransfer.getData("text/plain") : undefined)
      this.emit({ intents: [{ kind: "beforeinput", inputType: e.inputType, ...(data !== undefined ? { data } : {}), ...(range ? { range } : {}) }] })
    })
    on("compositionstart", e => {
      if (e.target !== root || this.ime || this.readOnly) return
      const start = this.read()
      const p = "node" in start ? null : start
      if (!p) return
      const same = p.anchor.leaf === p.head.leaf
      const seen: MutationRecord[] = []
      const watch = new MutationObserver(records => void seen.push(...records))
      watch.observe(root, { subtree: true, childList: true, characterData: true, characterDataOldValue: true })
      // The preedit is shown in one leaf. A selection of several is replaced when the text is known.
      const from = same ? Math.min(p.anchor.offset, p.head.offset) : p.head.offset
      this.ime = { leaf: p.head.leaf, from, to: same ? Math.max(p.anchor.offset, p.head.offset) : from, start, across: same ? null : [p.anchor, p.head], data: "", watch, seen }
      this.emit({ composing: { leaf: p.head.leaf, from, to: this.ime.to }, selection: start })
    })
    on("compositionupdate", e => {
      if (this.ime) this.ime.data = e.data
    })
    on("compositionend", e => this.finish(e.data))
    const transfer = (e: Event) => {
      const node = e.target as globalThis.Node
      const el = node.nodeType === 1 ? node as Element : node.parentElement
      return !e.defaultPrevented && !this.ime && root.contains(node) && !root.contains(el?.closest("[data-editor-ui]") ?? null)
    }
    for (const type of ["copy", "cut"] as const)
      on(type, e => {
        if (!transfer(e)) return
        e.preventDefault()
        this.clip = e.clipboardData
        try {
          this.emit({ intents: [{ kind: "key", key: type === "copy" ? "c" : "x", code: "", mods: 2 }] })
        } finally {
          this.clip = null
        }
      })
    on("paste", e => {
      if (!transfer(e)) return
      e.preventDefault()
      if (!this.readOnly) this.send("paste", e.clipboardData)
    })
    on("dragstart", e => {
      if (!transfer(e)) return
      this.clip = e.dataTransfer
      try {
        this.moving = this.emit({ intents: [{ kind: "key", key: "c", code: "", mods: 2 }] })
      } finally {
        this.clip = null
      }
    })
    on("dragover", e => { if (transfer(e)) e.preventDefault() })
    on("dragend", () => void (this.moving = false))
    on("drop", e => {
      if (!transfer(e)) return
      e.preventDefault()
      const [x, y] = this.origin(), hit = this.hitTest(e.clientX - x, e.clientY - y)
      const move = this.moving && !e.altKey && !e.ctrlKey
      this.moving = false
      if (hit !== null && typeof hit !== "number" && !this.readOnly) this.send("drop", e.dataTransfer, { at: hit, move })
    })
    on("focus", () => this.apply())
    on("selectionchange", () => {
      if (!this.ime && this.hasFocus() && this.root) {
        const sel = this.read()
        if (sel !== this.sent) this.emit({ selection: sel })
      }
    }, doc)
    defer(() => {
      this.ime?.watch.disconnect()
      this.root = this.ime = null
    })
  }
}

const blocks: Readonly<Record<string, string>> = {
  paragraph: "p", blockquote: "blockquote", code_block: "pre", bullet_list: "ul", task_list: "ul", toggle_list: "ul", ordered_list: "ol",
  list_item: "li", task_item: "li", toggle_item: "li", table: "table", table_row: "tr", table_cell: "td",
}
const marks = new Set(["strong", "em", "code"])
// Semantic elements for the browser: headings, paragraphs, lists and tables.
function tag(role: Role, node: Node | null) {
  if (role === "text") return node?.marks.find(m => marks.has(m.type))?.type ?? "span"
  if (role === "atom") return !node || node.spec.group === "inline" ? "span" : "div"
  if (node?.type === "heading") return "h" + Math.min(6, Math.max(1, Number(node.attrs.level) || 1))
  return (node && blocks[node.type]) ?? (node?.spec.group === "inline" ? "span" : "div")
}
export const webPlatform: Platform = {
  create: options => new DomHost(!!options.readOnly),
  editable: host => (element => (host as DomHost).attach(element as unknown as HTMLElement)) as Attachment,
  atomic: () => (element => {
    const el = element as unknown as HTMLElement
    el.setAttribute("contenteditable", "false")
  }) as Attachment,
  interactive: () => (element => (element as unknown as HTMLElement).setAttribute("data-editor-ui", "")) as Attachment,
  identity: (host, element: RenderTarget) => (host as DomHost).identity(element as unknown as Element),
  element: (role, node, spec): Child => jsx(("html:" + tag(role, node)) as "view", {
    ...spec,
    ...(node && role !== "text" ? { "data-node": node.type } : {}),
    ...(node?.marks.length ? { "data-mark": node.marks.map(m => m.type).join(" ") } : {}),
  }),
}
