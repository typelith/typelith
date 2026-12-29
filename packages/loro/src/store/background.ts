import { Worker } from "lith:worker"
import type { Commit, Write } from "./index.js"

/** Commits to the store at `path` from another thread, in order. The store must exist: open it here first. */
export function backgroundWriter(path: string): { write: Write; close(): void } {
  // A thread that stopped fails what it had been given; the next write starts another.
  const start = () => {
    const worker = new Worker(new URL("./writer.ts", import.meta.url), { workerData: path })
    // Closing the application does not wait for the thread: save() has taken over by then.
    worker.unref()
    const waiting: PromiseWithResolvers<void>[] = []
    const fail = (error: Error): void => {
      if (running?.worker === worker) running = null
      for (const w of waiting.splice(0)) w.reject(error)
    }
    worker.on("message", (value: unknown) => {
      const next = waiting.shift()
      if (value === null) next?.resolve()
      else next?.reject(new Error(String(value)))
    })
    worker.on("error", (e: unknown) => fail(e instanceof Error ? e : new Error(String(e))))
    worker.on("exit", () => fail(new Error("The save thread stopped")))
    return { worker, waiting }
  }
  let running: ReturnType<typeof start> | null = start()
  return {
    write(commit: Commit): Promise<void> {
      const { worker, waiting } = (running ??= start())
      const done = Promise.withResolvers<void>()
      waiting.push(done)
      worker.postMessage(commit)
      return done.promise
    },
    close(): void { void running?.worker.terminate() },
  }
}
