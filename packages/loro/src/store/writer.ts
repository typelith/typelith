// The thread behind background.ts: its own connection, one commit at a time.
import { parentPort, workerData } from "lith:worker"
import { LoroStore, type Commit } from "./index.js"

const port = parentPort!
// The first store at this path has migrated it.
const store = new LoroStore(workerData as string, undefined, false)
port.on("message", (value: unknown) => {
  let error: string | null = null
  try { store.commit(value as Commit) } catch (e) { error = e instanceof Error ? e.message : String(e) }
  port.postMessage(error)
})
