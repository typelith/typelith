// @deviation: R15 — A write parked across two backpressure releases in one synchronous stack continues once (WHATWG Streams); Node 26.12.1 queues a continuation per release and crashes with ERR_INTERNAL_ASSERTION on the second one.
// TransformStream backpressure re-flip; see tests/wpt/streams/README.md.
import { runAll } from "../../wpt/streams/harness.js";
import "../../wpt/streams/transform-reflip.js";

runAll("wpt-streams-transform-reflip");
