// BE-7.4 (B80.5, B80.6): the handles a request makes belong to it until its reply is delivered, and an object leaves the
// handle table outside the table's lock. Drives the C entries of the generated Probe.gen.swift; Probe.live counts objects.
import Foundation
import Probe

final class Answer { var bytes: [UInt8] = []; let done = DispatchSemaphore(value: 0) }
let onReply: LithReplyFn = { ctx, bytes, length, _, _, _ in
  let answer = Unmanaged<Answer>.fromOpaque(ctx!).takeUnretainedValue()
  answer.bytes = Array(UnsafeBufferPointer(start: bytes, count: length))
  answer.done.signal()
}
func finish(_ start: (UnsafeMutableRawPointer) -> Void) -> [UInt8] {
  let answer = Answer()
  start(Unmanaged.passUnretained(answer).toOpaque())
  answer.done.wait()
  return answer.bytes
}
func call(_ method: String, _ w: LithWriter) -> [UInt8] {
  finish { ctx in lith_bindgen_Probe_call(method, w.bytes, w.bytes.count, nil, nil, 0, onReply, ctx) }
}
func callAsync(_ method: String, _ w: LithWriter) -> [UInt8] {
  finish { ctx in lith_bindgen_Probe_call_async(method, w.bytes, w.bytes.count, nil, nil, 0, false, onReply, ctx) }
}
/** One batch operation: its method and arguments. */
func op(_ w: LithWriter, _ method: String, _ args: (LithWriter) -> Void) { w.u8(1); w.str(method); args(w) }
func slot(_ w: LithWriter, _ i: UInt32) { w.u8(1); w.fixed(i) }
/** A handle argument (one the caller already holds, so not `LithWriter.handle`). */
func held(_ w: LithWriter, _ id: UInt64) { w.u8(0); w.fixed(id) }
func batch(_ body: (LithWriter) -> Void) -> [UInt8] {
  let w = LithWriter()
  body(w)
  w.u8(0)
  return finish { ctx in lith_bindgen_Probe_batch(w.bytes, w.bytes.count, nil, nil, 0, false, onReply, ctx) }
}
func release(_ id: UInt64) { _ = finish { ctx in lith_bindgen_Probe_release(id, false, onReply, ctx) } }

var failures = 0
func check(_ what: String, _ actual: Int, _ expected: Int) {
  if actual != expected { failures += 1; print("FAIL \(what): \(actual), expected \(expected)") } else { print("ok \(what)") }
}
/** The writer of an asynchronous request goes away right after its reply. */
func settled(_ what: String, _ expected: Int) {
  for _ in 0..<200 where live != expected { usleep(10_000) }
  check(what, live, expected)
}
func number(_ n: Int32) -> (LithWriter) -> Void { { $0.fixed(n) } }

// success: the handles are the caller's until it releases them
let made = call("Probe:Thing.init", { let w = LithWriter(); w.fixed(Int32(7)); return w }())
check("a delivered result stays alive", live, 1)
let mine = try LithReader(Array(made.dropFirst()), []).handle(nil)
let pairOf = batch { w in op(w, "Probe:pair", number(1)) }
check("a batch replies with success", Int(pairOf[0]), 0)
settled("a delivered array of objects stays alive", 3)
let pr = LithReader(Array(pairOf.dropFirst()), [])
for id in try pr.arr(9, { r in try r.handle(nil) }) { release(id) }
settled("released objects are gone", 1)

// failure: only what the request made goes away
let failed = batch { w in
  op(w, "Probe:Thing.init", number(1))
  op(w, "Probe:pair", number(2))
  op(w, "Probe:sum") { slot($0, 0); held($0, mine) } // earlier results are usable inside the batch
  op(w, "Probe:refuse") { slot($0, 0) }
}
check("the batch fails", Int(failed[0]), 1)
settled("a failed batch leaves no object, and the caller's own is untouched", 1)
let trailing = call("Probe:Thing.init", { let w = LithWriter(); w.fixed(Int32(1)); w.u8(9); return w }())
check("trailing bytes fail the call", Int(trailing[0]), 1)
settled("a call that fails after making its object leaves none", 1)
check("an async call fails", Int(callAsync("Probe:later", { let w = LithWriter(); w.fixed(Int32(-1)); return w }())[0]), 1)
check("an async call succeeds", Int(callAsync("Probe:later", { let w = LithWriter(); w.fixed(Int32(1)); return w }())[0]), 0)
settled("the async result stays alive", 2)

// an object whose deinit uses the table
var reentered = 0
onDeinit = { if (try? LithHandles.object(mine)) == nil { reentered += 1 } }
DispatchQueue.global().asyncAfter(deadline: .now() + 10) { print("FAIL deadlock: a deinit entered the handle table under its lock"); fflush(stdout); _exit(1) }
release(mine)
check("the deinit ran and saw the handle gone", reentered, 1)
exit(failures == 0 ? 0 : 1)
