import type { DocJSON, NodeJSON, Selection, Slice, Step } from "../../src/api/index.ts"
import type { Action, Sample, Scenario } from "./protocol.ts"
import { corpus, family } from "./corpus.ts"

const strong = { type: "strong" }
const text = (value: string, bold = false): NodeJSON =>
  bold ? { type: "text", text: value, marks: [strong] } : { type: "text", text: value }
const block = (type: string, ...content: NodeJSON[]): NodeJSON =>
  content.length ? { type, content } : { type }
const p = (value = "") => (value ? block("paragraph", text(value)) : block("paragraph"))
const doc = (...content: NodeJSON[]): DocJSON => ({ type: "doc", content })
const lines = (...values: string[]) => doc(...values.map(v => p(v)))
const empty = lines("")
const sel = (anchor: number, head = anchor): Selection => ({ type: "text", anchor, head })
const slice = (content: readonly NodeJSON[], open = 0): Slice => ({ content, openStart: open, openEnd: open })
const replace = (
  from: number,
  to: number,
  content: readonly NodeJSON[] = [],
  open = 0,
  structure = false,
): Step => ({ type: "replace", from, to, slice: slice(content, open), structure })
const insert = (at: number, value: string) => replace(at, at, [text(value)])
const key = (key: string, mods = 0): Action => ({ type: "key", key, mods })
const type = (text: string): Action => ({ type: "type", text })
const select = (anchor: number, head = anchor): Action => ({ type: "select", selection: sel(anchor, head) })

function start(name: string, initial = empty, selection = sel(1)): Scenario {
  return { name, doc: initial, selection, rows: [] }
}
// null means no transaction. [] means a transaction without document steps.
function add(
  s: Scenario,
  action: Action,
  doc: DocJSON,
  selection: Selection,
  depth: number,
  steps: Step[] | null,
  extra: Partial<Sample> = {},
  delay = 600,
): void {
  s.rows.push({
    action,
    delay,
    expect: {
      consumed: true,
      commits: steps === null ? [] : [{ steps, doc }],
      doc,
      selection,
      storedMarks: null,
      clipboard: null,
      composing: false,
      undoDepth: depth,
      redoDepth: 0,
      ...extra,
    },
  })
}

function original(): Scenario {
  const s = start("corpus", lines("ab", "尾"))
  const actions = corpus.map(([op, v, n]): Action => {
    if (op === "type") return n ? key("Backspace") : type(String(v))
    if (op === "preedit" || op === "paste") return { type: op, text: String(v) }
    if (op === "select") return select(Number(v), n)
    if (op === "key") return key(String(v), n)
    if (op === "commit" || op === "copy") return { type: op }
    throw new Error(op)
  })
  const next = () => actions[s.rows.length]!
  const one = (a: string) => lines(a + "ab", "尾")
  add(s, next(), one("字"), sel(2), 1, [insert(1, "字")])
  for (let i = 0; i < 2; i++) add(s, next(), one("字"), sel(2), 1, null, { composing: true })
  add(s, next(), one("字你"), sel(3), 2, [insert(2, "你")])
  add(s, next(), one("字你" + family), sel(14), 3, [insert(3, family)])
  add(s, next(), one("字你"), sel(3), 4, [replace(3, 14)])
  const a = "字你é"
  add(s, next(), one(a), sel(5), 5, [insert(3, "é")])
  const split = replace(5, 5, [p(), p()], 1, true)
  add(s, next(), lines(a, "ab", "尾"), sel(7), 6, [split])
  add(s, next(), one(a), sel(5), 7, [replace(5, 7, [], 0, true)])
  add(s, next(), lines(a, "ab", "尾"), sel(7), 8, [split])
  const pasted = lines(a, "北京", "東京ab", "尾")
  add(s, next(), pasted, sel(13), 9, [replace(7, 7, [p("北京"), p("東京")], 1)])
  add(s, next(), pasted, sel(4, 1), 9, [])
  const marked = doc(block("paragraph", text("字你e", true), text("́")), ...pasted.content.slice(1))
  const mark: Step = { type: "addMark", from: 1, to: 4, mark: strong }
  add(s, next(), marked, sel(4, 1), 10, [mark])
  add(s, next(), pasted, sel(4, 1), 9, [{ ...mark, type: "removeMark" }], { redoDepth: 1 })
  add(s, next(), marked, sel(4, 1), 10, [mark])
  add(s, next(), marked, sel(12, 2), 10, [])
  const copied = [block("paragraph", text("你e", true), text("́")), p("北京"), p("東")]
  add(s, next(), marked, sel(12, 2), 10, null, {
    clipboard: { text: "你é\n\n北京\n\n東", slice: slice(copied, 1) },
  })
  const weather = doc(block("paragraph", text("字", true), text("🌧️")), p("冬京ab"), p("尾"))
  const rain = replace(2, 12, [p("🌧️"), p("冬")], 1)
  add(s, next(), weather, sel(8), 11, [rain])
  add(s, next(), marked, sel(12, 2), 10, [replace(2, 8, copied, 1)], { redoDepth: 1 })
  add(s, next(), weather, sel(8), 11, [rain])
  if (actions.length !== s.rows.length) throw new Error("unconsumed corpus")
  return s
}

function structures(): Scenario[] {
  const cases: Scenario[] = []
  function slash(kind: string, node: NodeJSON, pos: number, query = "", after: NodeJSON[] = []): void {
    const end = query.length + 2
    const s = start("slash-" + kind, lines("/" + query), sel(end))
    add(s, { type: "slash", kind, src: "river.png" }, doc(node, ...after), sel(pos), 1, [replace(0, end + 1, [node, ...after])])
    cases.push(s)
  }
  for (let level = 1; level <= 6; level++) {
    // The menu lists levels 4 to 6 only once searched for.
    slash("H" + level, { type: "heading", attrs: { level } }, 1, level > 3 ? "h" + level : "")
  }
  slash("blockquote", block("blockquote", p()), 2)
  slash("callout", { ...block("callout", p()), attrs: { kind: "NOTE" } }, 2)
  slash("code_block", { type: "code_block", attrs: { params: "" } }, 1)
  const item = block("list_item", p())
  const list = block("bullet_list", item)
  slash("bullet_list", list, 3)
  slash("ordered_list", { ...block("ordered_list", item), attrs: { order: 1 } }, 3)
  slash("task_list", block("task_list", { ...block("task_item", p()), attrs: { checked: false } }), 3)
  const cell = { type: "table_cell", attrs: { width: 0, head: false } }
  const row = block("table_row", cell, cell, cell)
  slash("table", block("table", row, row, row), 3, "", [p()])
  slash("image", block("paragraph", { type: "image", attrs: { src: "river.png", alt: "", title: null, width: 0 } }), 4, "", [p()])
  const exit = start("exit-empty-list", doc(list), sel(3))
  add(exit, key("Enter"), empty, sel(1), 1, [
    {
      type: "replaceAround",
      from: 0,
      to: 6,
      gapFrom: 2,
      gapTo: 4,
      insert: 0,
      structure: true,
      slice: slice([]),
    },
  ])
  cases.push(exit)
  return cases
}

export function scenarios(): Scenario[] {
  const ime = start("ime")
  for (const text of ["ni", "你"])
    add(ime, { type: "preedit", text }, empty, sel(1), 0, null, { composing: true })
  add(ime, { type: "commit" }, lines("你"), sel(2), 1, [insert(1, "你")])
  add(ime, { type: "undo" }, empty, sel(1), 0, [replace(1, 2)], { redoDepth: 1 })
  const cancel = start("cancel", lines("甲乙"), sel(3, 1))
  add(cancel, { type: "preedit", text: "yi" }, cancel.doc, cancel.selection, 0, null, { composing: true })
  add(cancel, { type: "cancel" }, cancel.doc, cancel.selection, 0, null)
  const invalid = start("bad-json")
  for (const input of [
    null,
    doc(),
    lines("x").content,
    doc(text("x")),
    doc(block("paragraph", text(""))),
    doc({ type: "heading", attrs: { level: 7 } }),
    doc(block("unknown")),
    doc(block("paragraph", { ...text("a"), marks: [strong, strong] })),
  ])
    add(invalid, { type: "parse", input }, empty, sel(1), 0, null, { consumed: false })
  const atom = start("atom", doc(p("x"), block("horizontal_rule"), p()), { type: "node", anchor: 3 })
  add(atom, key("a", 2), atom.doc, { type: "all" }, 0, [])
  add(atom, key("Backspace"), empty, sel(1), 1, [replace(0, 6, [p()])])
  const open = start("open-reverse", lines("ab", "cd"), sel(6, 2))
  const parts = [p("水"), p("火")]
  add(open, { type: "slice", slice: slice(parts, 1) }, lines("a水", "火d"), sel(6), 1, [
    replace(2, 6, parts, 1),
  ])
  const cluster = start(
    "zwj-across-marks",
    doc(block("paragraph", text("X👩", true), text(family.slice(2) + "Y"))),
    sel(13),
  )
  add(cluster, key("Backspace"), doc(block("paragraph", text("X", true), text("Y"))), sel(2), 1, [
    replace(2, 13),
  ])
  const pair = start("pairs")
  add(pair, type("「"), lines("「」"), sel(2), 1, [insert(1, "「」")])
  add(pair, type("」"), lines("「」"), sel(3), 1, [])
  add(pair, select(2), lines("「」"), sel(2), 1, [])
  add(pair, key("Backspace"), empty, sel(1), 2, [replace(1, 3)])
  const wrap = start("pair-reverse", lines("渡口"), sel(3, 1))
  add(wrap, type("“"), lines("“渡口”"), sel(4, 2), 1, [insert(3, "”"), insert(1, "“")])
  const paste = start("paste-no-pair")
  add(paste, { type: "paste", text: "“" }, lines("“"), sel(2), 1, [insert(1, "“")])
  const code = start("code-no-pair", doc({ type: "code_block", attrs: { params: "ts" } }))
  add(code, type("「"), doc({ ...block("code_block", text("「")), attrs: { params: "ts" } }), sel(2), 1, [
    insert(1, "「"),
  ])
  const combined = start("committed-pair")
  add(combined, { type: "preedit", text: "“”" }, empty, sel(1), 0, null, { composing: true })
  add(combined, { type: "commit" }, lines("“”"), sel(3), 1, [insert(1, "“”")])
  const find = start("replace-all", lines("ab ab"))
  add(find, { type: "replaceAll", find: "ab", replacement: "河" }, lines("河 河"), sel(2), 1, [
    replace(4, 6, [text("河")]),
    replace(1, 3, [text("河")]),
  ])
  const fold = start("fold-boundary", doc(p("a"), { type: "heading", attrs: { level: 1 } }, p()))
  fold.folded = [1]
  add(fold, { type: "moveDown" }, fold.doc, sel(1), 0, null, { consumed: false })
  const move = start("move-reverse", lines("ab", "c"), sel(3, 1))
  add(move, { type: "moveDown" }, lines("c", "ab"), sel(6, 4), 1, [replace(0, 7, [p("c"), p("ab")])])
  const veto = start("veto")
  veto.veto = true
  const locked = start("readonly", lines("a"), sel(2, 1))
  locked.readOnly = true
  for (const s of [locked, veto]) add(s, type("字"), s.doc, s.selection, 0, null, { consumed: false })
  add(locked, { type: "copy" }, locked.doc, locked.selection, 0, null, {
    clipboard: { text: "a", slice: slice([p("a")], 1) },
  })
  const widget = start("widget", lines("ab"))
  widget.widget = 2
  add(widget, type("水"), lines("水ab"), sel(2), 1, [insert(1, "水")], { widget: 3 })
  add(widget, { type: "destroy" }, lines("水ab"), sel(2), 1, null, { widget: null, destroyed: 1 })
  const history = start("groups")
  add(history, type("a"), lines("a"), sel(2), 1, [insert(1, "a")])
  add(history, type("b"), lines("ab"), sel(3), 1, [insert(2, "b")], {}, 499)
  add(history, type("c"), lines("abc"), sel(4), 2, [insert(3, "c")], {}, 500)
  add(history, { type: "undo" }, lines("ab"), sel(3), 1, [replace(3, 4)], { redoDepth: 1 })
  add(history, type("d"), lines("abd"), sel(4), 2, [insert(3, "d")])
  add(history, { type: "stale" }, lines("abd"), sel(4), 2, null, { consumed: false })
  const remote = start("remote")
  add(remote, type("a"), lines("a"), sel(2), 1, [insert(1, "a")])
  add(remote, { type: "remote", pos: 1, text: "远" }, lines("远a"), sel(3), 1, [insert(1, "远")])
  add(remote, { type: "undo" }, lines("远"), sel(2), 0, [replace(2, 3)], { redoDepth: 1 })
  const marks = start("stored")
  add(marks, key("b", 2), empty, sel(1), 0, [], { storedMarks: [strong] })
  add(marks, type("字"), doc(block("paragraph", text("字", true))), sel(2), 1, [
    replace(1, 1, [text("字", true)]),
  ])
  const long = start("long", lines("文".repeat(100000)), sel(50001))
  add(long, type("字"), lines("文".repeat(50000) + "字" + "文".repeat(50000)), sel(50002), 1, [
    insert(50001, "字"),
  ])
  return [
    original(),
    ime,
    cancel,
    invalid,
    atom,
    open,
    cluster,
    pair,
    find,
    fold,
    move,
    veto,
    locked,
    widget,
    history,
    remote,
    marks,
    long,
    wrap,
    paste,
    code,
    combined,
    ...structures(),
  ]
}
