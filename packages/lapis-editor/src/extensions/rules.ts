import type { Attrs, InputRule, NodeJSON } from "../api/index.ts"
import { carried, defaultBlockType, itemAt, tryDispatch } from "../api/structure.ts"

export function blockRule(match: RegExp, type: string, attrs: (m: RegExpExecArray) => Attrs = () => ({})): InputRule {
  return {
    match,
    run: (view, m, from, to) => tryDispatch(() => {
      const { state } = view
      const { doc, schema } = state
      const p = doc.resolve(from)
      if (!p.depth || p.parentOffset || p.parent.spec.isolating || to > p.start(p.depth) + p.parent.contentSize)
        return false
      const rest = p.parent.slice(to - from, p.parent.contentSize).content
      const plain = defaultBlockType(schema)
      /** What was of the line is of the block that it becomes. */
      const own = (type: string, more: Attrs = {}): NodeJSON => ({ type, attrs: { ...carried(schema, p.parent, type), ...more } })
      const body: NodeJSON = { type: plain, content: rest }
      let depth = p.depth
      let offset = 1
      let content: NodeJSON[]
      if (type === "horizontal_rule") {
        content = [{ type }, { ...own(plain), content: rest }]
        offset = 2
      } else if (type === "blockquote") {
        content = [{ ...own(type), content: [body] }]
        offset = 2
      } else if (type === "bullet_list" || type === "ordered_list" || type === "task_list" || type === "toggle_list") {
        const task = type === "task_list"
        // A typed "- " has already wrapped the paragraph before "[x] " arrives.
        if (task && m[0][0] === "[" && itemAt(p)) {
          if (depth < 3 || p.node(depth - 2).type !== "bullet_list" ||
              p.node(depth - 2).childCount !== 1 || p.node(depth - 1).childCount !== 1) return false
          depth -= 2
        }
        const item = task ? own("task_item", attrs(m)) : own(type === "toggle_list" ? "toggle_item" : "list_item")
        content = [{ type, ...(task ? {} : { attrs: attrs(m) }), content: [{ ...item, content: [body] }] }]
        offset = 3
      } else content = [{ ...own(type, attrs(m)), content: rest }]
      const start = p.before(depth)
      const tr = state.tr({ origin: "typing", time: state.now(), closeHistory: true })
      tr.replace(start, p.after(depth), { content, openStart: 0, openEnd: 0 })
      tr.setSelection({ type: "text", anchor: start + offset, head: start + offset })
      return view.dispatch(tr)
    }),
  }
}
