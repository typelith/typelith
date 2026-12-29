import type { InputRule } from "../api/index.ts"
import { tryDispatch } from "../api/structure.ts"

/** `**text**` and friends: drop the delimiters and mark what they enclosed. */
export function markRule(match: RegExp, type: string): InputRule {
  return {
    match,
    run: (view, m, from, to) => tryDispatch(() => {
      const { state } = view
      if (!state.schema.spec.marks.some(s => s.name === type)) return false
      const lead = m[1]!.length, text = m[3]!, width = m[2]!.length
      const start = from + lead, p = state.doc.resolve(start)
      if (p.parent.spec.marks && !p.parent.spec.marks.includes(type)) return false
      const tr = state.tr({ origin: "typing", time: state.now(), closeHistory: true })
      tr.delete(to - width, to).delete(start, start + width)
      const end = start + text.length
      tr.addMark(start, end, state.schema.mark(type)).setSelection({ type: "text", anchor: end, head: end })
      tr.setStoredMarks(p.marks().filter(mark => mark.type !== type))
      return view.dispatch(tr)
    }),
  }
}
// The first group is what precedes the opening delimiter, so that "**a*"
// does not close as emphasis.
export const markRules: readonly InputRule[] = [
  markRule(/(^|[^*])(\*\*)([^*\s]|[^*\s][^*]*[^*\s])\*\*$/, "strong"),
  markRule(/(^|[^*])(\*)([^*\s]|[^*\s][^*]*[^*\s])\*$/, "em"),
  markRule(/(^|[^~])(~~)([^~\s]|[^~\s][^~]*[^~\s])~~$/, "strike"),
  // One tilde is also a range ("3~5") and part of an address, so it opens after neither a letter, a digit nor a slash, and not before a digit.
  markRule(/(^|[^~\w\/])(~)((?!\d)[^~\s]|(?!\d)[^~\s][^~]*[^~\s])~$/, "strike"),
  markRule(/(^|[^`])(`)([^`]+)`$/, "code"),
]
