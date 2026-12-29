// Port of github.com/loro-dev/loro-prosemirror v0.4.4, 0e036a9bedb432ea7ae238c82d379e1a2fca11d6 (MIT, see LICENSE).
import type { Attrs, Mark, Node } from "@lapisui/editor"
import type { LoroText } from "../index.js"

export function textBlock(node: Node): boolean {
  return node.spec.content === "inline*" || node.spec.content === "text*"
}

export function marksOf(node: Node): Record<string, unknown> {
  const attrs: Record<string, unknown> = {}
  for (const mark of node.marks) attrs[mark.type] = mark.attrs ?? {}
  return attrs
}

export function readMarks(attrs: Record<string, unknown>): Mark[] {
  if (!attrs || typeof attrs !== "object" || Array.isArray(attrs)) throw new Error("Invalid marks")
  const result: Mark[] = []
  for (const name of Object.keys(attrs)) {
    const value = attrs[name]
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid mark " + name)
    result.push(Object.keys(value).length ? {type: name, attrs: value as Attrs} : {type: name})
  }
  return result
}

// Equivalent to simpleDiff, keeping a shared surrogate out of either edge.
function splitPair(s: string, at: number): boolean {
  const c = s.charCodeAt(at)
  return c >= 0xdc00 && c <= 0xdfff
}

export function difference(prev: string, next: string) {
  let start = 0, a = prev.length, b = next.length
  while (start < a && start < b && prev.charCodeAt(start) === next.charCodeAt(start)) start++
  if (start && splitPair(prev, start)) start--
  while (a > start && b > start && prev.charCodeAt(a - 1) === next.charCodeAt(b - 1)) { a--; b-- }
  if (splitPair(prev, a)) { a++; b++ }
  return {start, a, b}
}

function splice(text: LoroText, next: string): void {
  const prev = text.toString()
  if (prev === next) return
  const {start, a, b} = difference(prev, next)
  if (a > start) text.delete(start, a - start)
  if (b > start) text.insert(start, next.slice(start, b))
}

export function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  for (const key of keys) {
    if (!equal((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])) return false
  }
  return true
}

export function writeText(text: LoroText, nodes: Node[]): void {
  splice(text, nodes.map(n => n.text!).join(""))
  // Intersect old and new runs. Reasserting an unchanged mark would override
  // concurrent unmarks, even when it produces no visible change locally.
  const delta = text.toDelta()
  let i = 0, start = 0, limit = 0, end = 0
  for (const node of nodes) {
    const desired = marksOf(node)
    limit += node.text!.length
    while (start < limit) {
      if (start === end) end += delta[i++]!.insert.length
      const old: Record<string, unknown> = delta[i - 1]!.attributes ?? {}
      const range = {start, end: Math.min(end, limit)}
      for (const key of Object.keys(old)) if (desired[key] === undefined) text.unmark(range, key)
      for (const key of Object.keys(desired)) if (!equal(old[key], desired[key])) text.mark(range, key, desired[key])
      start = range.end
    }
  }
}
