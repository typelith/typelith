import type { Slice } from "./model.ts"

const name = "data-lapis-slice"
/** Containers in one another. Nothing an editor makes comes near it; a page can put any text on the clipboard. */
const deepest = 400

function shallow(json: string) {
  let depth = 0, quoted = false
  for (let i = 0; i < json.length; i++) {
    const c = json.charCodeAt(i)
    if (quoted) {
      if (c === 92) i++
      else if (c === 34) quoted = false
    } else if (c === 34) quoted = true
    else if (c === 91 || c === 123) {
      if (++depth > deepest) return false
    } else if (c === 93 || c === 125) depth--
  }
  return true
}
export const formatSlice = (slice: Slice) => JSON.stringify({ schemaVersion: 1, slice })
/** The slice written by `formatSlice`, or null. Its nodes are not checked against a schema. */
export function parseSlice(json: string): Slice | null {
  if (!shallow(json)) return null
  try {
    const value = JSON.parse(json) as { schemaVersion?: unknown; slice?: Partial<Slice> | null } | null
    const slice = value?.schemaVersion === 1 ? value.slice : null
    return slice && Array.isArray(slice.content) && Number.isInteger(slice.openStart) && Number.isInteger(slice.openEnd)
      ? { content: slice.content, openStart: slice.openStart!, openEnd: slice.openEnd! } : null
  } catch (e) {
    if (e instanceof SyntaxError) return null
    throw e
  }
}
/** Clipboard HTML that shows `body` in other programs and gives an editor the exact slice back. HTML is the one rich format
 * every system clipboard has, so a copy survives another process, a restart and a clipboard manager. */
export function withSlice(body: string, slice: Slice, inline = false): string {
  const tag = inline ? "span" : "div"
  const value = formatSlice(slice).replace(/&/g, "&amp;").replace(/'/g, "&#39;").replace(/</g, "&lt;")
  return '<meta charset="utf-8"><' + tag + " " + name + "='" + value + "'>" + body + "</" + tag + ">"
}
/** The slice in clipboard HTML, or null for HTML of another program. */
export function sliceOf(html: string): Slice | null {
  const at = html.slice(0, 2000).indexOf(" " + name + "=")
  if (at < 0) return null
  const from = at + name.length + 2, quote = html[from]
  if (quote !== '"' && quote !== "'") return null
  const to = html.indexOf(quote, from + 1)
  if (to < 0) return null
  const names: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", "#39": "'" }
  return parseSlice(html.slice(from + 1, to).replace(/&(?:amp|lt|gt|quot|apos|nbsp|#39);/g, found => names[found.slice(1, -1)]!))
}
