// WPT WHATWG Streams non-deviation conformance suite (636 cases across 10 upstream categories); see tests/wpt/streams/README.md.
import { runAll } from "../../wpt/streams/harness.js";
import "../../wpt/streams/async-iterator.js";
import "../../wpt/streams/byob.js";
import "../../wpt/streams/ordering.js";
import "../../wpt/streams/pipe.js";
import "../../wpt/streams/pipe-erroring.js";
import "../../wpt/streams/readable.js";
import "../../wpt/streams/strategies.js";
import "../../wpt/streams/tee.js";
import "../../wpt/streams/transform.js";
import "../../wpt/streams/writable.js";

runAll("wpt-streams");
