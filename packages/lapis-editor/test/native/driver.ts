import type { MountedEditorView } from "../../src/core/view.ts"
import type { Action, Clock, Mount } from "../contract/protocol.ts"
import { runContract } from "../contract/run.ts"
import { writerAction } from "../contract/writer.ts"
import { NativeDriver } from "./host.ts"

export class WriterDriver extends NativeDriver {
  override writerInput(view: MountedEditorView, initial: Mount, clock: Clock, action: Action) {
    return writerAction(view, initial, clock, action)
  }
}
export function contract(): void {
  const driver = new WriterDriver()
  try {
    runContract(driver, trace => console.log(JSON.stringify(trace)))
  } finally {
    driver.close()
  }
}
