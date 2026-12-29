import type { Attrs, Doc, Mark, Node, NodeJSON, Slice, Schema } from "./model.ts"
import type { Command, Snapshot, State, Transaction } from "./state.ts"
import { defaultBlockType, tableDepth, tryDispatch } from "./structure.ts"

export type Axis = "row" | "column"
type Grid = NodeJSON[][]
/** Position of the first character of a cell. */
export function cellStart(doc: Doc, table: number, row: number, column: number): number {
  const node = doc.nodeAt(table)
  if (!node?.spec.isolating || row >= node.childCount) throw new RangeError("missing cell")
  let pos = table + 1
  for (let i = 0; i < row; i++) pos += node.child(i).nodeSize
  const cells = node.child(row)
  if (column >= cells.childCount) throw new RangeError("missing cell")
  pos++
  for (let i = 0; i < column; i++) pos += cells.child(i).nodeSize
  return pos + 1
}
export interface CellRange {
  readonly table: number
  readonly top: number
  readonly bottom: number
  readonly left: number
  readonly right: number
}
/** The rectangle of cells a text selection spans, or null inside one cell. */
export function cellRange(s: Pick<Snapshot, "doc" | "selection">): CellRange | null {
  if (s.selection.type !== "text" || s.selection.anchor === s.selection.head) return null
  const a = s.doc.resolve(s.selection.anchor), b = s.doc.resolve(s.selection.head)
  const d = tableDepth(a)
  if (!d || tableDepth(b) !== d || a.start(d) !== b.start(d) || a.start(d + 2) === b.start(d + 2)) return null
  const rows = [a.index(d), b.index(d)], columns = [a.index(d + 1), b.index(d + 1)]
  return {
    table: a.before(d), top: Math.min(...rows), bottom: Math.max(...rows),
    left: Math.min(...columns), right: Math.max(...columns),
  }
}
export function cellsIn(doc: Doc, r: CellRange): { pos: number; size: number }[] {
  const out: { pos: number; size: number }[] = []
  for (let i = r.top; i <= r.bottom; i++)
    for (let j = r.left; j <= r.right; j++) {
      const pos = cellStart(doc, r.table, i, j) - 1
      out.push({ pos, size: doc.nodeAt(pos)!.nodeSize })
    }
  return out
}
/** Whether the first row and the first column of a table are its headings. */
export interface Headings {
  readonly row: boolean
  readonly column: boolean
}
const gridOf = (table: NodeJSON): Grid => table.content!.map(row => [...row.content!])
/** The rows of a slice that is one table. */
export function clipboardGrid(schema: Schema, content: readonly NodeJSON[]): Grid | null {
  const table = content.length === 1 ? content[0]! : null
  if (!table || !schema.spec.nodes.some(n => n.name === table.type && n.isolating && n.group === "block")) return null
  const node = schema.fromJSON(table)
  if (!node.childCount || !node.child(0).childCount || !node.child(0).child(0).spec.isolating) return null
  return gridOf(table)
}
/** What the cells alone say. The corner belongs to both, so it decides only where there is no other cell. */
function shown(rows: Grid): Headings {
  const head = (c: NodeJSON) => !!c.attrs?.head
  const top = rows[0]!.slice(1), side = rows.slice(1).map(row => row[0]!), corner = head(rows[0]![0]!)
  const column = side.length > 0 && side.every(head), row = top.length ? top.every(head) : corner && !column
  return { row, column: side.length ? column : corner && !row }
}
function headingsIn(table: NodeJSON): Headings {
  const rows = gridOf(table), cells = shown(rows), { headRow, headColumn } = table.attrs ?? {}
  if (rows.length > 1 && rows[0]!.length > 1) return cells
  return { row: typeof headRow === "boolean" ? headRow : cells.row, column: typeof headColumn === "boolean" ? headColumn : cells.column }
}
export const headings = (table: Node): Headings => headingsIn(table.toJSON())
/** The table with these cells. A single row or column cannot show both headings, so there the table itself says which it has,
 * when the cells would be taken for something else. */
function withHeadings(table: NodeJSON, content: NodeJSON[], on: Headings): NodeJSON {
  const { headRow: _row, headColumn: _column, ...attrs } = table.attrs ?? {}
  const rows = gridOf({ ...table, content }), cells = shown(rows), single = rows.length === 1 || rows[0]!.length === 1
  const say = single && (on.row || on.column) && (cells.row !== on.row || cells.column !== on.column)
  return { ...table, attrs: say ? { ...attrs, headRow: on.row, headColumn: on.column } : attrs, content }
}
const inHeading = (on: Headings, i: number, j: number) => (on.row && i === 0) || (on.column && j === 0)
const setHead = (c: NodeJSON, head: boolean): NodeJSON => c.attrs && !!c.attrs.head !== head ? { ...c, attrs: { ...c.attrs, head } } : c
/** The rectangle as a table of its own. */
export function sliceCells(doc: Doc, r: CellRange): NodeJSON {
  const table = doc.nodeAt(r.table)!.toJSON(), on = headingsIn(table)
  return withHeadings(table, table.content!.slice(r.top, r.bottom + 1).map(row => ({ ...row, content: row.content!.slice(r.left, r.right + 1) })),
    { row: on.row && !r.top, column: on.column && !r.left })
}
/** The text of a table as other programs take it: a line for each row, tabs between the cells. */
export function tableText(table: NodeJSON): string {
  const text = (n: NodeJSON): string => n.text ?? (n.type === "hard_break" ? " " : (n.content ?? []).map(text).join(""))
  return table.content!.map(row => row.content!.map(cell => text(cell).replace(/[\t\n]/g, " ")).join("\t")).join("\n")
}
const begin = (s: State) => s.tr({ origin: "command", time: s.now(), closeHistory: true })
/** `end`: the caret goes to the end of the cell. `contentOnly`: the same cells with other content, so they keep their headings. */
type Change = (rows: Grid) => { rows: Grid; row: number; column: number; end?: boolean; contentOnly?: boolean } | null
function applyHeadings(tr: Transaction, table: number, rows: Grid, attrs: Attrs) {
  const node = tr.doc.nodeAt(table)!
  for (const name of ["headRow", "headColumn"])
    if (attrs[name] !== node.attrs[name]) tr.step({ type: "attr", pos: table, name, value: attrs[name] ?? null })
  rows.forEach((row, i) => row.forEach((c, j) => {
    const head = !!c.attrs?.head
    if (head !== !!node.child(i).child(j).attrs.head) tr.step({ type: "attr", pos: cellStart(tr.doc, table, i, j) - 1, name: "head", value: head })
  }))
}
// `change` sees the cells without the headings of the first row and column, which stay where they are whatever becomes of the
// cells. Rows that stay as they are stay out of the step: an undo leaves what others wrote in them since.
function rewrite(tr: Transaction, table: number, change: Change): boolean {
  const node = tr.doc.nodeAt(table)
  if (!node?.spec.isolating || !node.childCount) return false
  const json = node.toJSON(), on = headingsIn(json)
  const original = gridOf(json).map((row, i) => row.map((c, j) => inHeading(on, i, j) ? setHead(c, false) : c))
  const grid = original.map(row => row.slice())
  // A row that is still there, or moved, keeps its attributes.
  const from = new Map(grid.map((row, i) => [row, json.content![i]!] as const)), type = node.child(0).type
  const next = change(grid)
  if (!next) return false
  if (!next.rows.length || !next.rows[0]!.length) {
    tr.replace(table, table + node.nodeSize, { content: [{ type: defaultBlockType(tr.before.schema) }], openStart: 0, openEnd: 0 })
    tr.setSelection({ type: "text", anchor: table + 1, head: table + 1 })
  } else {
    const same = (i: number, j: number) => {
      const row = next.rows[j]!
      return from.get(row) === json.content![i] && row.length === original[i]!.length && row.every((c, k) => c === original[i]![k])
    }
    let left = 0, a = node.childCount, b = next.rows.length, startRow = table + 1, endRow = startRow + node.contentSize
    while (left < a && left < b && same(left, left)) startRow += node.child(left++).nodeSize
    while (left < a && left < b && same(a - 1, b - 1)) { endRow -= node.child(--a).nodeSize; b-- }
    const rows = next.rows.map((row, i) => ({ ...(from.get(row) ?? { type }), content: row.map((c, j) =>
      next.contentOnly ? setHead(c, !!node.child(i).child(j).attrs.head) : inHeading(on, i, j) ? setHead(c, true) : c) }))
    if (left < a || left < b) tr.replace(startRow, endRow, { content: rows.slice(left, b), openStart: 0, openEnd: 0 })
    if (!next.contentOnly) applyHeadings(tr, table, rows.map(row => row.content), withHeadings(json, rows, on).attrs!)
    const row1 = Math.max(0, Math.min(next.row, next.rows.length - 1))
    const start = cellStart(tr.doc, table, row1, Math.max(0, Math.min(next.column, next.rows[0]!.length - 1)))
    const at = next.end ? start + tr.doc.resolve(start).parent.contentSize : start
    tr.setSelection({ type: "text", anchor: at, head: at })
  }
  return true
}
function edit(table: number, change: Change): Command {
  return (s, dispatch) => tryDispatch(() => {
    const tr = begin(s)
    return rewrite(tr, table, change) && (dispatch ? dispatch(tr) : true)
  })
}
const blank = (cell: NodeJSON): NodeJSON => ({ type: cell.type, ...(cell.attrs ? { attrs: cell.attrs } : {}) })
const plainRow = (cell: NodeJSON): NodeJSON => {
  const { type, attrs } = blank(cell)
  return attrs && "head" in attrs ? { type, attrs: { ...attrs, head: false } } : blank(cell)
}
/** `cross`: the column, or the row, the caret goes to in the new cells. */
export function insertCells(table: number, axis: Axis, index: number, count = 1, cross = 0): Command {
  return edit(table, rows => {
    if (axis === "row") {
      const like = rows[Math.min(Math.max(1, index), rows.length - 1)]!
      const added = Array.from({ length: count }, () => like.map((c, i) =>
        rows.length > 1 && index > 0 ? blank(c) : rows.every(r => r[i]!.attrs?.head) ? blank(c) : plainRow(c)))
      rows.splice(index, 0, ...added)
      return { rows, row: index, column: cross }
    }
    for (const row of rows) {
      const like = row[Math.min(Math.max(1, index), row.length - 1)]!
      const cell = row.length > 1 && index > 0 ? blank(like) : row.every(c => c.attrs?.head) ? blank(like) : plainRow(like)
      row.splice(index, 0, ...Array.from({ length: count }, () => cell))
    }
    return { rows, row: cross, column: index }
  })
}
export function deleteCells(table: number, axis: Axis, index: number, count = 1, cross = 0): Command {
  return edit(table, rows => {
    if (axis === "row") rows.splice(index, count)
    else for (const row of rows) row.splice(index, count)
    return { rows, row: axis === "row" ? index : cross, column: axis === "column" ? index : cross }
  })
}
/** Add rows and columns at the end, or with negative numbers take them away there, in one step. The first ones stay. */
export function growCells(table: number, rows: number, columns: number): Command {
  return edit(table, grid => {
    const tall = grid.length, wide = grid[0]!.length, height = Math.max(1, tall + rows), width = Math.max(1, wide + columns)
    if (height === tall && width === wide) return null
    const like = (i: number, j: number) => {
      const cell = grid[Math.min(i, tall - 1)]![Math.min(j, wide - 1)]!
      return tall > 1 && wide > 1 ? blank(cell) : plainRow(cell)
    }
    const out = Array.from({ length: height }, (_, i) => {
      // Rows that stay are changed in place: that is how they keep their attributes.
      const row = grid[i] ?? []
      row.splice(width)
      for (let j = row.length; j < width; j++) row.push(like(i, Math.min(j, width - 1)))
      return row
    })
    return { rows: out, row: Math.min(tall, height - 1), column: 0 }
  })
}
const atCaret = (run: (table: number, row: number, column: number) => Command): Command => (s, dispatch) => {
  if (s.selection.type !== "text") return false
  const p = s.doc.resolve(s.selection.head), d = tableDepth(p)
  return !!d && run(p.before(d), p.index(d), p.index(d + 1))(s, dispatch)
}
export const insertTableRow = (where: "before" | "after"): Command =>
  atCaret((table, row, column) => insertCells(table, "row", where === "before" ? row : row + 1, 1, column))
export const insertTableColumn = (where: "before" | "after"): Command =>
  atCaret((table, row, column) => insertCells(table, "column", where === "before" ? column : column + 1, 1, row))
export const deleteTableRow: Command = atCaret((table, row, column) => deleteCells(table, "row", row, 1, column))
export const deleteTableColumn: Command = atCaret((table, row, column) => deleteCells(table, "column", column, 1, row))
export function moveCell(dir: 1 | -1): Command {
  return (state, dispatch) => tryDispatch(() => {
    const { doc, selection } = state
    if (selection.type !== "text") return false
    const p = doc.resolve(selection.head), d = tableDepth(p)
    if (!d) return false
    const row = p.node(d + 1)
    const col = p.index(d + 1) + dir
    const tr = state.tr({ origin: "command", time: state.now() })
    let pos: number
    if (col >= 0 && col < row.childCount)
      pos = dir > 0 ? p.after(d + 2) + row.child(col).nodeSize - 1 : p.before(d + 2) - 1
    else if (dir < 0) {
      if (!p.index(d)) return false
      pos = p.before(d + 1) - 2
    } else if (p.index(d) + 1 < p.node(d).childCount)
      pos = p.after(d + 1) + p.node(d).child(p.index(d) + 1).child(0).nodeSize
    else
      return insertCells(p.before(d), "row", p.index(d) + 1)(state, dispatch)
    tr.setSelection({ type: "text", anchor: pos, head: pos })
    return dispatch ? dispatch(tr) : true
  })
}
export function duplicateCells(table: number, axis: Axis, index: number): Command {
  return edit(table, rows => {
    if (axis === "row") rows.splice(index + 1, 0, rows[index]!)
    else for (const row of rows) row.splice(index + 1, 0, row[index]!)
    return { rows, row: axis === "row" ? index + 1 : 0, column: axis === "column" ? index + 1 : 0 }
  })
}
/** Move a row or column so that it ends up at index `to`. The headings stay in place. */
export function moveCells(table: number, axis: Axis, from: number, to: number): Command {
  return edit(table, rows => {
    const size = axis === "row" ? rows.length : rows[0]!.length
    if (from === to || to < 0 || to >= size) return null
    if (axis === "row") rows.splice(to, 0, ...rows.splice(from, 1))
    else for (const row of rows) row.splice(to, 0, ...row.splice(from, 1))
    return { rows, row: axis === "row" ? to : 0, column: axis === "column" ? to : 0 }
  })
}
const emptied = (range: CellRange, text = ""): Change => rows => {
  for (let i = range.top; i <= range.bottom; i++)
    for (let j = range.left; j <= range.right; j++) rows[i]![j] = blank(rows[i]![j]!)
  if (text) rows[range.top]![range.left] = { ...rows[range.top]![range.left]!, content: [{ type: "text", text }] }
  return { rows, row: range.top, column: range.left, end: true, contentOnly: true }
}
export const clearCells = (range: CellRange): Command => edit(range.table, emptied(range))
/** The same in a transaction, with `text` in the first of the cells. */
export const emptyCells = (tr: Transaction, range: CellRange, text = "") => rewrite(tr, range.table, emptied(range, text))
/**
 * Put the content of cells into cells, one for one. A rectangle that the grid covers a whole number of times is filled with it. Any
 * other takes it once, from its first cell, as a caret does: right and down, and the table grows for what is past its edge.
 */
export function fillCells(tr: Transaction, cells: readonly (readonly NodeJSON[])[], allow?: (range: CellRange) => boolean): boolean {
  const { doc, selection } = tr, range = cellRange(tr)
  const height = cells.length, width = Math.max(...cells.map(row => row.length))
  let table: number, top: number, left: number, high = height, wide = width
  if (range) {
    ({ table, top, left } = range)
    const rows = range.bottom - top + 1, columns = range.right - left + 1
    if (rows % height === 0 && columns % width === 0) [high, wide] = [rows, columns]
  } else {
    if (selection.type !== "text") return false
    const p = doc.resolve(selection.head), d = tableDepth(p)
    if (!d) return false
    table = p.before(d)
    top = p.index(d)
    left = p.index(d + 1)
  }
  if (allow && !allow({ table, top, left, bottom: top + high - 1, right: left + wide - 1 })) return false
  return rewrite(tr, table, rows => {
    const contentOnly = top + high <= rows.length && left + wide <= rows[0]!.length
    while (rows[0]!.length < left + wide) for (const row of rows) row.push(blank(row[row.length - 1]!))
    while (rows.length < top + high) rows.push(rows[rows.length - 1]!.map(rows.length > 1 ? blank : plainRow))
    for (let i = 0; i < high; i++)
      for (let j = 0; j < wide; j++) {
        const content = cells[i % height]![j % width]?.content, cell = blank(rows[top + i]![left + j]!)
        rows[top + i]![left + j] = content?.length ? { ...cell, content } : cell
      }
    return { rows, row: top + high - 1, column: left + wide - 1, end: true, contentOnly }
  })
}
export function setCells(table: number, attrs: (row: number, column: number, now: Attrs) => Attrs): Command {
  return (s, dispatch) => tryDispatch(() => {
    const node = s.doc.nodeAt(table)
    if (!node?.spec.isolating) return false
    const tr = begin(s)
    for (let i = 0; i < node.childCount; i++)
      for (let j = 0; j < node.child(i).childCount; j++) {
        const now = node.child(i).child(j).attrs, next = attrs(i, j, now)
        const pos = cellStart(s.doc, table, i, j) - 1
        for (const name of Object.keys(next))
          if (next[name] !== now[name]) tr.step({ type: "attr", pos, name, value: next[name]! })
      }
    return tr.steps.length > 0 && (dispatch ? dispatch(tr) : true)
  })
}
/** Make the first row, or column, a heading or not. The other one stays as it is, also in the corner that they share. */
export function setHeading(table: number, axis: Axis, on: boolean): Command {
  return (s, dispatch) => tryDispatch(() => {
    const node = s.doc.nodeAt(table)
    if (!node?.spec.isolating) return false
    const json = node.toJSON(), now = headingsIn(json)
    const next = axis === "row" ? { row: on, column: now.column } : { row: now.row, column: on }
    if (now[axis] === on) return false
    const line = (i: number, j: number) => axis === "row" ? i === 0 : j === 0
    const rows = gridOf(json).map((row, i) => row.map((c, j) => line(i, j) ? setHead(c, inHeading(next, i, j)) : c))
    const attrs = withHeadings(json, rows.map(content => ({ type: "", content })), next).attrs!, tr = begin(s)
    applyHeadings(tr, table, rows, attrs)
    return dispatch ? dispatch(tr) : true
  })
}
/** Give the text of a range a mark, or take the marks of that type from it whatever their attributes. */
export function setMark(tr: Transaction, from: number, to: number, mark: Mark, on: boolean): void {
  if (on) {
    tr.addMark(from, to, mark)
    return
  }
  const found: { from: number; to: number; mark: Mark }[] = []
  tr.doc.nodesBetween(from, to, (n, at) => {
    for (const m of n.marks)
      if (m.type === mark.type) found.push({ from: Math.max(from, at), to: Math.min(to, at + n.nodeSize), mark: m })
    return true
  })
  for (const f of found) tr.removeMark(f.from, f.to, f.mark)
}
/** The same over every cell of the rectangle, and no other. */
export function markCells(s: State, range: CellRange, mark: Mark, on: boolean): Transaction | null {
  const tr = begin(s)
  for (const { pos, size } of cellsIn(s.doc, range)) setMark(tr, pos, pos + size, mark, on)
  return tr.steps.length ? tr : null
}
/** Blocks pasted into a cell keep their text, marks and line breaks, not their structure. */
export function flatten(schema: Schema, slice: Slice): NodeJSON[] {
  const lines: NodeJSON[][] = []
  const spec = (type: string) => schema.spec.nodes.find(n => n.name === type)
  const inline = (n: NodeJSON) => spec(n.type)?.group === "inline"
  function walk(nodes: readonly NodeJSON[]) {
    let run: NodeJSON[] | null = null
    for (const n of nodes) {
      if (inline(n)) {
        if (!run) lines.push((run = []))
        if (n.type !== "text" || !n.text!.includes("\n")) run.push(n)
        else for (const [i, text] of n.text!.split("\n").entries()) {
          if (i) lines.push((run = []))
          if (text) run.push({ ...n, text })
        }
        continue
      }
      run = null
      const source = n.attrs?.source
      if (typeof source === "string") for (const text of source.split("\n")) lines.push(text ? [{ type: "text", text }] : [])
      else if (n.content?.length) walk(n.content)
      else if (spec(n.type)?.content) lines.push([])
    }
  }
  walk(slice.content)
  const hard = spec("hard_break")
  return lines.flatMap((line, i) => i ? [hard ? { type: "hard_break" } : { type: "text", text: " " }, ...line] : line)
}
