import type { Doc, EditorView, Plugin, Schema } from "@lapisui/editor"
import type { LoroDoc } from "../index.js"
import { configure, readEditor, sync } from "./mapping.js"
import { replacePlain } from "./replace.js"
import { remote } from "./remote.js"

export { holds, holdsBlock, readEditor, remember, rewriteEditor, writeEditor, type Known } from "./mapping.js"

export interface SyncPlugin extends Plugin<never> {
  attach(view: EditorView | null): void
  readonly visits: number
}

/** `read`: the document just read from `doc`. It is not read again while the version of `doc` is the same. */
export function loroSyncPlugin(doc: LoroDoc, now: () => number = () => Date.now(), read?: Doc): SyncPlugin {
  let known = read && { node: read, at: doc.version() }
  function held(schema: Schema): Doc | null {
    const at = doc.version()
    if (known && at.length === known.at.length && at.every((v, i) => v === known!.at[i])) return known.node
    const node = readEditor(doc, schema)
    known = node ? { node, at } : undefined
    return node
  }
  let view: EditorView | null = null
  let writing = false, pending = false, behind = false, visits = 0
  let off: (() => void) | undefined
  let cancel: (() => void) | undefined

  function pull(): void {
    if (!view || writing) return
    pending = true
    try {
      const state = view.state
      const next = held(state.schema)
      if (!next) throw new Error("Missing remote document")
      if (!state.doc.eq(next) && !view.dispatch(remote(state, next, now()))) {
        throw new Error("Remote transaction rejected")
      }
    } finally {
      pending = false
    }
  }

  function detach(): void {
    off?.()
    cancel?.()
    off = undefined
    cancel = undefined
    view = null
  }

  return {
    key: "loro-sync",
    get visits() { return visits },
    init(state) {
      configure(doc, state.schema)
      const current = held(state.schema)
      if (!current) sync(doc, state.doc, state.schema)
      else pending = !state.doc.eq(current)
    },
    attach(next) {
      detach()
      if (!next) return
      view = next
      cancel = doc.beforeVersionChange(() => {
        if (view?.composing && !view.finishComposition()) throw new Error("Composition still active")
      })
      off = doc.subscribe(pull)
      try {
        pull()
      } catch (error) {
        detach()
        throw error
      }
    },
    filterTransaction(change) {
      return !change.steps.length || change.meta.origin === "remote" || (!doc.readOnly && !pending)
    },
    applied(change) {
      visits = 0
      if (!change.steps.length || change.meta.origin === "remote") return
      writing = true
      try {
        if (behind) sync(doc, change.doc, change.before.schema)
        else {
          behind = true
          visits = replacePlain(doc, change)
          if (!visits) sync(doc, change.doc, change.before.schema, change.before.doc)
        }
        behind = false
      } catch (error) {
        // What it wrote is not known. Writing the document anew keeps the next saves from failing for good.
        sync(doc, change.doc, change.before.schema)
        behind = false
        throw error
      } finally { writing = false }
    },
    destroy: detach
  }
}
