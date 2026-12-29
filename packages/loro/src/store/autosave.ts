import type { Draft, Projection } from "./index.js"

// One scheduler per mounted draft. A failed save leaves the draft dirty.
// Retry on the next edit or explicit flush, without spinning on disk errors.
export class Autosave {
  private readonly draft: Draft
  private readonly project: () => Projection
  private readonly onError: (error: unknown) => void
  private timer: ReturnType<typeof setTimeout> | undefined
  private since: number | undefined

  constructor(draft: Draft, project: () => Projection, onError: (error: unknown) => void) {
    this.draft = draft
    this.project = project
    this.onError = onError
  }

  get dirty(): boolean { return this.since !== undefined }

  changed(): void {
    const now = Date.now()
    this.draft.noteEdit(now)
    // No timer: the previous one already saved, or did not. Either way, count again from this edit.
    if (this.timer === undefined || this.since === undefined) this.since = now
    const delay = Math.min(400, Math.max(0, this.since + 2000 - now))
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = undefined
      try { this.save(true) } catch (error) { this.onError(error) }
    }, delay)
  }

  private save(automatic: boolean): void {
    this.draft.save(this.project(), automatic)
    this.since = undefined
  }

  flush(): void {
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = undefined
    if (this.dirty) this.save(false)
    else this.draft.assertCurrent()
    this.draft.endGroup()
  }
}
