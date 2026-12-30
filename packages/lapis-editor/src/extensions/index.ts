import { hardBreak, markKeys } from "./shortcuts.ts"
import type { Child } from "@lapisui/core"
import type { Attrs, Command, Extension, NodeViewFactory, SlashItem } from "../api/index.ts"
import {
  cellNewline,
  exitBlock,
  itemAt,
  tableDepth,
} from "../api/structure.ts"
import { moveCell } from "../api/table.ts"
import { taskView, calloutView, codeView } from "./views.ts"
import { blockRule } from "./rules.ts"
import { markRules } from "./marks.ts"
import { switchToggle, toggleEnter } from "./toggle.ts"
export { setToggle, switchToggle, toggleAt, toggleEnter } from "./toggle.ts"

type Standard = Extension<Child>
function inBlock(type: string, key: "enter" | "backspace"): Command {
  return (s, dispatch) => {
    if (s.selection.type !== "text") return false
    const p = s.doc.resolve(s.selection.head)
    for (let d = p.depth; d > 0; d--)
      if (p.node(d).type === type) return s.commands[key](s, dispatch)
    return false
  }
}
function listKey(type: string, lift: boolean): Command {
  return (s, dispatch) => {
    if (s.selection.type !== "text") return false
    const p = s.doc.resolve(s.selection.head), d = itemAt(p)
    if (!d || p.index(d) || p.node(d).type !== type) return false
    return (lift ? s.commands.liftListItem(type) : s.commands.sinkListItem(type))(s, dispatch)
  }
}
function listKeys(type: string) {
  return { Tab: listKey(type, false), "Shift-Tab": listKey(type, true), Enter: inBlock(type, "enter") }
}
export function paragraphExtension(): Standard {
  return {
    name: "paragraph", keymap: { "Shift-Enter": hardBreak }, nodes: [
      { name: "paragraph", group: "block", content: "inline*" },
      { name: "text", group: "inline" },
      { name: "hard_break", group: "inline", atom: true },
    ],
  }
}
export function headingExtension(): Standard {
  return {
    name: "heading",
    nodes: [{ name: "heading", group: "block", content: "inline*", defining: true,
      attrs: { level: { kind: "number", default: 1, values: [1, 2, 3, 4, 5, 6] } } }],
    inputRules: [blockRule(/^(#{1,6}) $/, "heading", m => ({ level: m[1]!.length }))],
    nodeClass: n => n.type === "heading" ? (n.attrs.level === 1 ? "text-3xl font-bold" : "text-xl font-bold") : undefined,
    keymap: { Enter: inBlock("heading", "enter") },
  }
}
export function marksExtension(): Standard {
  return {
    name: "marks", marks: [{ name: "strong" }, { name: "em" }, { name: "strike" }, { name: "code", code: true },
      { name: "link", inclusive: false, attrs: { href: { kind: "string" } } }],
    keymap: markKeys,
    inputRules: markRules,
    markClass: m => m.type === "strong" ? "font-bold" : m.type === "em" ? "italic" : m.type === "strike" ? "line-through" : m.type === "link" ? "underline" : m.type === "code" ? "font-mono" : undefined,
  }
}
export function listExtension(): Standard {
  return {
    name: "list", nodes: [
      { name: "bullet_list", group: "block", content: "list_item+" },
      { name: "ordered_list", group: "block", content: "list_item+", attrs: { order: { kind: "number", default: 1 }, style: { kind: "string", default: null, optional: true } } },
      { name: "list_item", content: "paragraph block*", defining: true },
    ],
    inputRules: [blockRule(/^[-*+] $/, "bullet_list"), blockRule(/^([1ai])\. $/, "ordered_list", (m): Attrs => (m[1] === "1" ? {} : { style: m[1] === "a" ? "alpha" : "roman" }))],
    keymap: listKeys("list_item"),
  }
}
export function taskListExtension(factory: NodeViewFactory<Child> = taskView): Standard {
  return {
    name: "task_list", nodes: [
      { name: "task_list", group: "block", content: "task_item+" },
      { name: "task_item", content: "paragraph block*", defining: true, attrs: { checked: { kind: "boolean", default: false } } },
    ],
    nodeViews: { task_item: factory },
    inputRules: [blockRule(/^(?:- )?\[([ xX]?)\] $/, "task_list", m => ({ checked: /x/i.test(m[1]!) }))],
    keymap: listKeys("task_item"),
  }
}
/** Items whose content folds away. The host hides it while `open` is false and draws the control. */
export function toggleListExtension(): Standard {
  return {
    name: "toggle_list", nodes: [
      { name: "toggle_list", group: "block", content: "toggle_item+" },
      { name: "toggle_item", content: "paragraph block*", defining: true, attrs: { open: { kind: "boolean", default: true } } },
    ],
    inputRules: [blockRule(/^>>? $/, "toggle_list")],
    keymap: { ...listKeys("toggle_item"), Enter: toggleEnter, "Mod-Enter": switchToggle },
  }
}
export function blockquoteExtension(): Standard {
  return {
    name: "blockquote", nodes: [{ name: "blockquote", group: "block", content: "block+" }],
    nodeClass: n => n.type === "blockquote" ? "border-l-2 pl-4" : undefined,
    inputRules: [blockRule(/^" $/, "blockquote")], keymap: { Enter: inBlock("blockquote", "enter") },
  }
}
export function calloutExtension(factory: NodeViewFactory<Child> = calloutView): Standard {
  return {
    name: "callout", nodes: [{ name: "callout", group: "block", content: "block+",
      attrs: { kind: { kind: "string", default: "note", values: ["note", "tip", "warning"] } } }],
    nodeViews: { callout: factory }, keymap: { Enter: inBlock("callout", "enter") },
  }
}
export function codeBlockExtension(factory: NodeViewFactory<Child> = codeView): Standard {
  return {
    name: "code_block", nodes: [{ name: "code_block", group: "block", content: "text*", marks: [], code: true,
      attrs: { params: { kind: "string", default: "" } } }],
    nodeViews: { code_block: factory }, inputRules: [blockRule(/^`{3}$/, "code_block")],
    keymap: { Enter: inBlock("code_block", "enter"), "Mod-Enter": exitBlock, Backspace: inBlock("code_block", "backspace") },
  }
}
/** A width of 0 shares the table evenly. */
export const cellAttrs = {
  width: { kind: "number", default: 0 },
  head: { kind: "boolean", default: false },
} as const
/** Which headings a table of one row or one column has, when its cells cannot tell. */
export const tableAttrs = {
  headRow: { kind: "boolean", default: null, optional: true },
  headColumn: { kind: "boolean", default: null, optional: true },
} as const
export function tableExtension(): Standard {
  return {
    name: "table", nodes: [
      { name: "table", content: "table_row+", group: "block", isolating: true, attrs: tableAttrs },
      { name: "table_row", content: "table_cell+" },
      { name: "table_cell", content: "inline*", isolating: true, attrs: cellAttrs },
    ],
    keymap: {
      Tab: moveCell(1),
      "Shift-Tab": moveCell(-1),
      Enter: cellNewline,
      "Shift-Enter": cellNewline,
      "Mod-Enter": exitBlock,
      Backspace: inBlock("table", "backspace"),
    },
  }
}

export * from "../api/blocks.ts"
export { dropSelected, openSelected, selected, sliceSelected, type Selected, type Span } from "../api/selected.ts"
export { sliceOf, withSlice } from "../api/transfer.ts"
export {
  cellRange, cellStart, cellsIn, clearCells, deleteCells, duplicateCells, flatten, growCells, headings, insertCells, markCells, moveCell, moveCells, setCells, setHeading, setMark, sliceCells, tableText,
  deleteTableColumn, deleteTableRow, insertTableColumn, insertTableRow,
  type Axis, type CellRange, type Headings,
} from "../api/table.ts"
export {
  cellNewline,
  exitBlock,
  tableDepth,
}
export function horizontalRuleExtension(): Standard {
  return {
    name: "horizontal_rule", nodes: [{ name: "horizontal_rule", group: "block", atom: true }],
    nodeClass: n => n.type === "horizontal_rule" ? "border-t" : undefined,
    inputRules: [blockRule(/^---$/, "horizontal_rule")],
  }
}
export function imageExtension(factory?: NodeViewFactory<Child>): Standard {
  return {
    name: "image", nodes: [{ name: "image", group: "inline", atom: true,
      attrs: { src: { kind: "string" }, alt: { kind: "string", default: "" } } }],
    nodeViews: factory ? { image: factory } : {},
  }
}
export function slashMenuHelper(slashItems: readonly SlashItem[] = []): Standard {
  return { name: "slash", slashItems }
}
