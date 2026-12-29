// @deviation: R13 — tee() closes its branches at microtask level as WHATWG Streams specifies; Node defers that to the non-standard process.nextTick (nodejs/node#39758), so its transcripts differ by where "closed" falls relative to the tick chain.
// WPT streams (ordering, tee close path) ported to the static subset; see tests/wpt/streams/README.md.
import { runAll } from "../../wpt/streams/harness.js";
import "../../wpt/streams/ordering-tee.js";

runAll("wpt-streams-ordering-tee");
