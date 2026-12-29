// Match the workspace compiler's relative .js -> .ts resolution in Node.
import "../../host-node/src/ts-loader.mjs"
import assert from "node:assert/strict"
import { LoroList, LoroText } from "@typelith/loro"

export function measure(action) {
  const calls = []
  const methods = [[LoroList.prototype, "child"], [LoroText.prototype, "toDelta"], [LoroText.prototype, "toString"]]
  const undo = methods.map(([proto, key]) => {
    const original = proto[key]
    proto[key] = function (...args) { calls.push(key); return original.apply(this, args) }
    return () => { proto[key] = original }
  })
  try {
    action()
    assert.deepEqual(calls, ["child", "child"])
  } finally {
    for (const reset of undo) reset()
  }
}
