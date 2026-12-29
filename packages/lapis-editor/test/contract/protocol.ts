import type { DocJSON, Mark, Selection, Step, Slice } from "../../src/api/index.ts"
export { writerSpec } from "./spec.ts"

export type Action =
  | { type: "type" | "preedit" | "paste"; text: string }
  | { type: "commit" | "cancel" | "copy" | "undo" | "redo" | "destroy" | "stale" | "moveDown" }
  | { type: "key"; key: string; mods: number } // Shift=1, Mod=2
  | { type: "select"; selection: Selection }
  | { type: "parse"; input: unknown }
  | { type: "remote"; pos: number; text: string }
  | { type: "slice"; slice: Slice }
  | { type: "slash"; kind: string; src: string }
  | { type: "replaceAll"; find: string; replacement: string }

export interface Mount {
  doc: DocJSON
  selection: Selection
  readOnly?: boolean
  veto?: boolean
  widget?: number
  folded?: number[]
}
export interface Commit {
  steps: readonly Step[]
  doc: DocJSON
}
export interface Sample {
  consumed: boolean
  commits: readonly Commit[]
  doc: DocJSON
  selection: Selection
  storedMarks: readonly Mark[] | null
  clipboard: { text: string; slice: Slice } | null
  composing: boolean
  undoDepth: number
  redoDepth: number
  widget?: number | null
  destroyed?: number
}
export interface Row {
  action: Action
  expect: Sample
  delay: number
}
export interface Scenario extends Mount {
  name: string
  rows: Row[]
}
export class Clock {
  time = 1_800_000_000_000
  now = (): number => this.time
  advance(ms: number): void {
    this.time += ms
  }
}
// mount always starts a fresh session. inject waits for host acknowledgement.
// sample drains only this action's commits and clipboard. Keep the last state
// readable after explicit destroy. dispose also releases the host fixture.
export interface Driver {
  mount(initial: Mount, clock: Clock): void
  inject(action: Action): boolean
  sample(consumed: boolean): Sample
  dispose(): void
}
