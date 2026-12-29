import type { Schema, SchemaSpec } from "./model.ts"
import type { Command } from "./state.ts"
import type { EditorView, Input, NodeViewFactory, Plugin } from "./view.ts"
import type { Extension, ExtensionBundle } from "./extension.ts"
import { selected } from "./selected.ts"
import { tryDispatch } from "./structure.ts"
import { isCode } from "../extensions/shortcuts.ts"

function chord(key: string, modifiers: readonly string[]) {
  const mods = modifiers.map(m => m.toLowerCase())
  return (mods.some(m => ["mod", "meta", "control", "ctrl", "cmd"].includes(m)) ? "mod-" : "") +
    (mods.includes("alt") ? "alt-" : "") + (mods.includes("shift") ? "shift-" : "") + key.toLowerCase()
}

function prefix(view: EditorView, input: Extract<Input, { type: "text" }>) {
  const { doc } = view.state
  const p = doc.resolve(input.from)
  if (!input.text || isCode(view.state, input.from)) return ""
  return p.parent.textBetween(0, p.parentOffset, "", () => "\ufffc") + input.text
}

function type(view: EditorView, input: Extract<Input, { type: "text" }>) {
  const { state } = view
  const tr = state.tr({ origin: input.committedIME ? "composition" : "typing", time: state.now() })
  const at = input.from + input.text.length
  return view.dispatch(tr.insertText(input.text, input.from, input.to).setSelection({ type: "text", anchor: at, head: at }))
}

function unique<T extends { readonly name: string }>(items: readonly T[]) {
  const seen = new Set<string>()
  return items.filter(item => !seen.has(item.name) && seen.add(item.name))
}

// Each entry point binds its own schema constructor at build time.
export function composer(schema: (spec: SchemaSpec) => Schema) {
  return function composeExtensions<C>(extensions: readonly Extension<C>[], options: Pick<SchemaSpec, "unknownAttrs"> = {}): ExtensionBundle<C> {
    const ordered = unique([...extensions].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0)))
    const nodes = unique(ordered.flatMap(e => e.nodes ?? []))
    if (!nodes.some(n => n.name === "doc")) nodes.unshift({ name: "doc", content: "block+" })
    if (!nodes.some(n => n.name === "text")) nodes.push({ name: "text", group: "inline" })
    const marks = unique(ordered.flatMap(e => e.marks ?? []))
    const nodeViews: Record<string, NodeViewFactory<C>> = Object.create(null)
    const hooks = ordered.flatMap(e => e.plugin ? [e.plugin] : [])
    const handlers = ordered.map(e => {
      if (e.nodeViews) for (const key of Object.keys(e.nodeViews)) nodeViews[key] ??= e.nodeViews[key]!
      const keys = new Map<string, Command>()
      if (e.keymap) for (const key of Object.keys(e.keymap)) {
        const parts = key.split("-")
        keys.set(chord(parts.pop()!, parts), e.keymap[key]!)
      }
      return { e, keys }
    })
    const plugin: Plugin<C> = {
      key: "extensions",
      init(state) { for (const p of hooks) p.init?.(state) },
      composition(view, active) { for (const p of hooks) p.composition?.(view, active) },
      filterTransaction(change) { return hooks.every(p => p.filterTransaction?.(change) !== false) },
      applied(change, state) { for (const p of hooks) p.applied?.(change, state) },
      decorations(state) { return hooks.flatMap(p => p.decorations?.(state) ?? []) },
      destroy() { for (const p of hooks) p.destroy?.() },
      handleInput(view, input) {
        return tryDispatch(() => {
          const text = input.type === "text" && selected(view.state).type === "text" ? prefix(view, input) : ""
          let typed = false
          for (const { e, keys } of handlers) {
            if (input.type === "key") {
              const command = keys.get(chord(input.key, input.modifiers))
              if (command && view.run(command)) return true
            }
            if (input.type === "text" && text) {
              for (const rule of e.inputRules ?? []) {
                rule.match.lastIndex = 0
                const m = rule.match.exec(text)
                if (!m || m.index + m[0].length !== text.length) continue
                // The text goes in first, on its own, so that one undo gives back exactly what was typed.
                if (!typed && !type(view, input)) return false
                typed = true
                const to = input.from + input.text.length
                if (rule.run(view, m, to - m[0].length, to)) return true
              }
            }
            if (!typed && e.plugin?.handleInput?.(view, input)) return true
          }
          return typed
        })
      },
    }
    return {
      schema: schema({ ...options, nodes, marks }), nodeViews, plugin, plugins: [plugin],
      slashItems: ordered.flatMap(e => e.slashItems ?? []),
      nodeClass: n => ordered.map(e => e.nodeClass?.(n)).filter(Boolean).join(" "),
      markClass: m => ordered.map(e => e.markClass?.(m)).filter(Boolean).join(" "),
    }
  }
}
