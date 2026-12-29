import type { Intent, TransferItem } from "./surface.ts"
import type { MountedEditorView } from "./view.ts"
import { formatSlice, parseSlice, sliceOf } from "../api/transfer.ts"
import type { Change, Transfer } from "../api/index.ts"
import { bounds, cursor } from "./transform.ts"
import { erase } from "./commands.ts"
import { selected } from "../api/selected.ts"

export const privateMime = "application/x-lapis-slice+json"
export function encode(data: Transfer): TransferItem[] {
  const items = [{ mime: "text/plain", data: data.text }]
  if (data.markdown !== undefined) items.push({ mime: "text/markdown", data: data.markdown })
  if (data.html !== undefined) items.push({ mime: "text/html", data: data.html })
  if (data.slice) items.push({ mime: privateMime, data: formatSlice(data.slice) })
  return items
}
function decode(items: TransferItem[], files: Transfer["files"] = []): Transfer {
  const read = (type: string) => items.find(i => i.mime === type)?.data
  const raw = read(privateMime), markdown = read("text/markdown"), html = read("text/html")
  const slice = (raw ? parseSlice(raw) : null) ?? (html ? sliceOf(html) : null)
  return {
    text: read("text/plain") ?? "",
    files,
    ...(markdown ? { markdown } : {}),
    ...(html ? { html } : {}),
    ...(slice ? { slice } : {}),
  }
}
/** The name that a shortcut matches: with Ctrl or Meta, a letter of a layout that is not Latin (`с`) counts as the letter of
 *  its key (`code` "KeyC"), as in browsers' own shortcuts. */
export function latinKey(key: string, code: string, mods: number) {
  return mods & 10 && /^[^\x00-\x7f]$/.test(key) && /^Key[A-Z]$/.test(code) ? code[3]!.toLowerCase() : key
}
export function key(view: MountedEditorView, key: string, code: string, mods: number) {
  const modifiers: string[] = []
  if (mods & 1) modifiers.push("Shift")
  if (mods & 10) modifiers.push("Mod")
  if (mods & 8) modifiers.push("Meta")
  if (mods & 2) modifiers.push("Control")
  if (mods & 4) modifiers.push("Alt")
  return view.handle({ type: "key", key: latinKey(key, code, mods), code, modifiers })
}
/** What an edit is about that says so itself, as positions of the document. */
export type Target = readonly [from: number, to: number]
/** What an input method deletes around the selection, which stays. The Web has no such input type. */
const surrounding = "deleteSurroundingText"
const lineDeletion = /^delete(?:Soft|Hard)Line(Backward|Forward)$/
/** The target of an intent that has its own: not the selection, and never replaced by it. null: it is not in the document any more.
 *  undefined: the intent is about the selection. */
export function targetOf(view: MountedEditorView, input: Intent): Target | null | undefined {
  if (input.kind !== "beforeinput" || (input.inputType !== "insertReplacementText" && input.inputType !== surrounding && !lineDeletion.test(input.inputType)))
    return undefined
  const [from, to] = (input.range ?? []).map(p => view.docView.posInLeaf(p))
  return from === undefined || to === undefined || from === null || to === null ? null : [Math.min(from, to), Math.max(from, to)]
}
/** The target after the changes that the intents before it made. */
export function moveTarget([from, to]: Target, input: Intent, changes: readonly Change[]): Target | null {
  const line = input.kind === "beforeinput" ? lineDeletion.exec(input.inputType) : null
  let a = from, b = to
  for (const { mapping } of changes) {
    // What was typed at the caret belongs to the line up to the caret, and not to the word that is replaced.
    a = mapping.map(a, line?.[1] === "Backward" ? -1 : 1)
    b = mapping.map(b, line || from === to ? 1 : -1)
  }
  return a > b || (a === b && from !== to) ? null : [a, b]
}
export function intent(view: MountedEditorView, input: Intent, afterIntent = false, target = targetOf(view, input)): boolean {
  if (target === null) return false
  if (input.kind === "key") {
    if (input.mods & 10) {
      const k = latinKey(input.key, input.code, input.mods).toLowerCase()
      if (k === "c" || k === "x") return view.copy(k === "x")
      if (k === "v") return view.pastes.start((input.mods & 1) !== 0)
    }
    return key(view, input.key, input.code, input.mods)
  }
  if (!afterIntent && !target && input.kind === "beforeinput" && input.range) {
    const [a, b] = input.range
    const sel = view.state.selection
    const sameRange = (s: ReturnType<typeof view.docView.toSurface>) =>
      s !== null && "anchor" in s &&
      s.anchor.leaf === a.leaf && s.anchor.offset === a.offset &&
      s.head.leaf === b.leaf && s.head.offset === b.offset
    if (!sameRange(view.sentSelection()) && !sameRange(view.docView.toSurface(sel))) {
      const anchor = view.docView.posAtPoint(a), head = view.docView.posAtPoint(b)
      if ((sel.type !== "text" || sel.anchor !== anchor || sel.head !== head) && !view.select(cursor(anchor, head)))
        return false
    }
  }
  const { state } = view
  const [from, to] = bounds(state.doc, state.selection)
  if (input.kind !== "beforeinput") {
    const { clipboard, readOnly } = view.options, drop = input.kind === "drop"
    const at = input.at ? view.docView.posAtPoint(input.at) : from
    const textOnly = !drop && input.items.every(i => i.mime === "text/plain")
    const receive = (files?: Transfer["files"]) => {
      const data = decode(input.items, files)
      if (textOnly && !data.files.length && view.clipboard?.text === data.text) return view.clipboard
      return clipboard?.receive && !readOnly ? clipboard.receive(data, drop) : data
    }
    const files = input.files
    if (files instanceof Promise || files?.length) {
      const done = view.pastes.wait(false, drop ? at : undefined)
      if (files instanceof Promise) void files.then(read => view.destroyed ? null : receive(read)).then(done, () => {
        if (!view.destroyed) clipboard?.refused?.()
        done(null)
      })
      else done(receive(files))
      return true
    }
    if (input.move) return view.moveSelection(at)
    // A menu's Paste carries the text alone. The clipboard may hold more.
    if (textOnly && clipboard?.read) return view.pastes.start(false)
    const data = receive(files)
    if (!data) return true
    return drop ? view.handle({ type: "drop", at, data }) : view.pastes.put(data)
  }
  switch (input.inputType) {
    case "insertParagraph":
      return key(view, "Enter", "Enter", 0)
    case "insertLineBreak":
      return key(view, "Enter", "Enter", 1)
    case "deleteContentBackward":
      return key(view, "Backspace", "Backspace", 0)
    case "deleteContentForward":
      return key(view, "Delete", "Delete", 0)
    case "deleteWordBackward":
    case "deleteWordForward":
    case "deleteSoftLineBackward":
    case "deleteSoftLineForward":
    case "deleteHardLineBackward":
    case "deleteHardLineForward": {
      const back = input.inputType.endsWith("Backward")
      if (selected(state).type !== "text") return key(view, back ? "Backspace" : "Delete", "", 0)
      if (view.guarded(back ? -1 : 1)) return true
      const tr = state.tr({ origin: "typing", time: state.now() })
      try {
        if (target) {
          const [a, b] = target
          // The caret is at that end of the line, or there is only the end of a block: what Backspace and Delete do there.
          if (a === b || (!state.doc.textBetween(a, b, "", () => "\ufffc") && state.doc.resolve(a).parent !== state.doc.resolve(b).parent)) {
            const { selection } = state, at = back ? b : a
            if (selection.type !== "text" || selection.anchor !== at || selection.head !== at) view.select(cursor(at))
            const name = back ? "Backspace" : "Delete"
            return key(view, name, name, 0)
          }
          tr.setSelection(cursor(a, b))
        }
        return erase(tr, back, "word") && view.dispatch(tr)
      } catch (e) {
        if (e instanceof RangeError) return false
        throw e
      }
    }
    case surrounding: {
      if (!target) return false
      const tr = state.tr({ origin: "typing", time: state.now() })
      try {
        tr.setSelection(cursor(target[0], target[1]))
        return erase(tr, true) && view.dispatch(tr.setSelection(tr.mapping.mapSelection(state.selection)))
      } catch (e) {
        if (e instanceof RangeError) return false
        throw e
      }
    }
    case "historyUndo":
      return key(view, "z", "KeyZ", 2)
    case "historyRedo":
      return key(view, "z", "KeyZ", 3)
    case "deleteByCut":
      return view.copy(true)
    case "insertCompositionText":
    case "insertText":
    case "insertReplacementText":
      // Without a text it is not known what comes in the place of the old one, which stays.
      if (target)
        return input.data !== undefined && view.handle({ type: "text", from: target[0], to: target[1], text: input.data, committedIME: false })
      if (input.inputType === "insertText" && input.data === "\t") {
        key(view, "Tab", "Tab", 0)
        return true
      }
      return view.handle({ type: "text", from, to, text: input.data ?? "", committedIME: input.inputType === "insertCompositionText" })
    default:
      return false
  }
}
