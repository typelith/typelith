// @deviation: R3 — pipeTo waits for the write of a byte chunk read together with the source close, and stops when the destination errored before the chunk arrived (WHATWG Streams); Node 26.12.1 resolves before that write settled under preventClose and asserts (ERR_INTERNAL_ASSERTION) in forwardChunk.
// pipeTo cases where Node departs from the spec; see tests/wpt/streams/README.md.
import { runAll } from "../../wpt/streams/harness.js";
import "../../wpt/streams/pipe-spec.js";

runAll("wpt-streams-pipe-spec");
