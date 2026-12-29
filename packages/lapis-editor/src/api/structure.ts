import type { Attrs, Node, Position, Scalar, Schema } from "./model.ts"
import type { Command } from "./state.ts"

export function tryDispatch(run: () => boolean) {
  try {
    return run()
  } catch (error) {
    if (error instanceof RangeError) return false
    throw error
  }
}

export function defaultBlockType(schema: Schema): string {
  const blocks = schema.spec.nodes.filter(n => n.group === "block")
  const spec = blocks.find(n => n.content === "inline*") ?? blocks[0]
  if (!spec) throw new RangeError("missing block")
  return spec.name
}

/** The attributes of a block that go on to one of the given kind made from it; undefined when there are none. */
export function carried(schema: Schema, from: Node, type: string): Attrs | undefined {
  const to = schema.spec.nodes.find(n => n.name === type)?.attrs
  const kept: Record<string, Scalar> = {}
  let some = false
  for (const name of Object.keys(from.attrs)) {
    const value = from.attrs[name]
    if (value !== undefined && value !== null && from.spec.attrs?.[name]?.carry && to?.[name]?.carry) {
      kept[name] = value
      some = true
    }
  }
  return some ? kept : undefined
}

export function itemAt(p: Position) {
  for (let d = p.depth; d > 1; d--) {
    const item = p.node(d)
    if (p.node(d - 1).spec.content === item.type + "+" &&
        !item.spec.group && !item.spec.isolating && item.spec.content?.includes("block")) return d
  }
  return 0
}

export function tableDepth(p: Position) {
  const d = p.depth
  if (d < 3 || !p.parent.spec.isolating) return 0
  const row = p.node(d - 1), table = p.node(d - 2)
  return row.spec.content === p.parent.type + "+" && table.spec.content === row.type + "+" ? d - 2 : 0
}

export const cellNewline: Command = (state, dispatch) => tryDispatch(() => {
  const { doc, schema, selection } = state
  if (selection.type !== "text") return false
  const p = doc.resolve(Math.min(selection.anchor, selection.head))
  if (!tableDepth(p) || !schema.spec.nodes.some(n => n.name === "hard_break")) return false
  return state.commands.insertNode(schema.node("hard_break"))(state, dispatch)
})

export const exitBlock: Command = (state, dispatch) => tryDispatch(() => {
  const { doc, schema, selection } = state
  if (selection.type === "all") return false
  const p = doc.resolve(selection.type === "text" ? Math.min(selection.head, selection.anchor) : selection.anchor)
  if (!p.depth) return false
  const at = p.after(1)
  const tr = state.tr({ origin: "command", time: state.now() })
  tr.replace(at, at, { content: [schema.node(defaultBlockType(schema)).toJSON()], openStart: 0, openEnd: 0 })
  tr.setSelection({ type: "text", anchor: at + 1, head: at + 1 })
  return dispatch ? dispatch(tr) : true
})
