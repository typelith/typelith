// @deviation: R14 — A failed write precondition of pipeTo's pump stops the pump and rejects with the stored error (WHATWG Streams); Node 26.12.1 crashes with ERR_INTERNAL_ASSERTION in forwardChunk on this path.
// pipeTo write-precondition failure; see tests/wpt/streams/README.md.
import { runAll } from "../../wpt/streams/harness.js";
import "../../wpt/streams/pipe-write-fail.js";

runAll("wpt-streams-pipe-write-fail");
