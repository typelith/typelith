import type { Change, Plugin, State } from "../../src/api/index.ts"
import { Clock, type Commit, type Driver, type Mount, type Sample, type Scenario } from "./protocol.ts"
import { scenarios } from "./scenarios.ts"

// Install as the final plugin on each real view, and drain at each sample.
// Reapply public steps to the exact prior State, never the already advanced view.
export class Recorder implements Plugin<never> {
  readonly key = "contract-replay"
  private pending: Commit[] = []
  applied(change: Change, state: State): void {
    const replay = change.before.tr(change.meta)
    for (const step of change.steps) replay.step(step)
    state.schema.check(replay.doc)
    if (!replay.doc.eq(state.doc) || !change.doc.eq(state.doc))
      throw new Error("step replay diverged at revision " + state.revision)
    this.pending.push({ steps: change.steps, doc: state.doc.toJSON() })
  }
  drain(): Commit[] {
    const result = this.pending
    this.pending = []
    return result
  }
}

export interface Trace {
  scenario: string
  checkpoint: number
  sample: Sample
  undoFirst: Sample[]
  redoFirst: Sample[]
}

function session(driver: Driver, s: Scenario, end: number, order: string): Sample[] {
  const clock = new Clock()
  const initial: Mount = { doc: s.doc, selection: s.selection }
  if (s.veto !== undefined) initial.veto = s.veto
  if (s.widget !== undefined) initial.widget = s.widget
  if (s.folded !== undefined) initial.folded = s.folded
  if (s.readOnly !== undefined) initial.readOnly = s.readOnly
  driver.mount(initial, clock)
  const samples: Sample[] = []
  try {
    for (let i = 0; i <= end; i++) {
      const row = s.rows[i]!
      clock.advance(row.delay)
      // Destroy is terminal. Walk its retained checkpoint on the still-live replica.
      if (order && row.action.type === "destroy") break
      const sample = driver.sample(driver.inject(row.action))
      if (!order) samples.push(sample)
    }
    if (order) {
      const row = s.rows[end]!
      const before = row.expect
      // External transactions must be refused while the host owns preedit.
      // Cancel on the history replica, then walk the untouched committed state.
      if (before.composing) {
        samples.push(driver.sample(driver.inject({ type: "remote", pos: 1, text: "!" })))
        samples.push(driver.sample(driver.inject({ type: "cancel" })))
      }
      for (let pass = 0; pass < 2; pass++) {
        const undo = (order === "undo") === (pass === 0)
        const count =
          pass === 1 ? before.undoDepth + before.redoDepth : undo ? before.undoDepth : before.redoDepth
        for (let i = 0; i <= count; i++) {
          clock.advance(600)
          samples.push(driver.sample(driver.inject({ type: undo ? "undo" : "redo" })))
        }
      }
    }
    return samples
  } finally {
    driver.dispose()
  }
}

export function runContract(driver: Driver, emit: (trace: Trace) => void): void {
  for (const s of scenarios()) {
    const main = session(driver, s, s.rows.length - 1, "")
    for (let i = 0; i < main.length; i++) {
      emit({
        scenario: s.name,
        checkpoint: i,
        sample: main[i]!,
        undoFirst: session(driver, s, i, "undo"),
        redoFirst: session(driver, s, i, "redo"),
      })
    }
  }
}
