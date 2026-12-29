import { writeUiCommit } from "../../packages/lapis/src/host/protocol/ui-commit.gen.js";
import { UI_EVENTS_MAGIC, UI_EVENTS_VERSION } from "../../packages/lapis/src/host/protocol/ui-events.gen.js";
import { PRESENTED_VERSION } from "../../packages/lapis/src/host/protocol/presented.gen.js";
import { wideRoundTrip } from "./wide.js";
// Real archive probe. The same buffer must be visible on both sides of each
// hand-off.
import { getNativeHost } from "../../packages/lapis/src/host/native/native.js";

function check(ok: boolean): void {
  if (!ok) throw new Error("Lapis segment invariant failed");
}

const slotBase = 16_777_216;
const host = getNativeHost();
host.start(64, 32, 0, 0, 8192);
const root = host.createElement(1);
const child = host.createElement(1);
const commitBuffer = host.uiCommitBuffer();
const ui = new Uint32Array(commitBuffer);
check(Atomics.compareExchange(ui, 0, 0, 1) === 0);
Atomics.store(ui, 0, 0);
writeUiCommit(commitBuffer, {
  transaction: 17, chunk: 0, last: 1, open: 0,
  handles: [root % slotBase, Math.floor(root / slotBase), child % slotBase, Math.floor(child / slotBase)],
  operations: [1, 0, 1, 0xffffffff], styles: [], semantics: [], editCommands: [],
  strings: { ends: [0], bytes: new Uint8Array(0) },
  exitLeases: [], palettes: [], paletteValues: new Float64Array(0),
});
check(Atomics.load(ui, 0) === 2);
host.flushChunk(17, 0, true);
check(Atomics.load(ui, 0) === 0 && Atomics.load(ui, 16) === 0);
check(host.parent(child) === root);
host.beginScene(root);
host.layout(root, 64, 32);
check(host.nodeBox(root, 2) === 64);
const value = host.valueCreate(1.5, 0);
const values = new Uint32Array(host.presentedPage(true, 0));
const control = new Uint32Array(host.presentedControl());
const page = new Uint32Array(host.presentedPage(false, 0));
const eventBuffer = host.eventBuffer(false);
const events = new Uint32Array(eventBuffer);
host.generateScene();
const scene = host.commit();
host.step(16);
const version = Atomics.load(control, 0);
check(version % 2 === 0);
const offset = root % slotBase * 12;
check(Atomics.load(page, offset) === root);
check(Atomics.load(page, offset + 4) === 0x42800000); // f32(64)
check(Atomics.load(control, 1) === PRESENTED_VERSION && Atomics.load(control, 2) === scene && Atomics.load(control, 3) === 0 && Atomics.load(control, 0) === version);
const row = value % slotBase * 8;
check(Atomics.load(values, row) === value);
check(Atomics.load(values, row + 4) === 0 && Atomics.load(values, row + 5) === 0x3ff80000);
const count = host.pollEventSegment(-1);
check(count > 0 && Atomics.compareExchange(events, 0, 2, 3) === 2);
check(Atomics.load(events, 16) === UI_EVENTS_MAGIC && Atomics.load(events, 17) === UI_EVENTS_VERSION);
// The single events section has its row count in directory word 9 after the 16 control words.
check(Atomics.load(events, 22) === 1 && Atomics.load(events, 25) === count);
Atomics.store(events, 0, 0);
host.valueRelease(value);
host.commit();
host.step(16);
const replacement = host.valueCreate(5, 0);
check(replacement === value + slotBase);
host.valueSet(value, 12, false);
host.valueSet(replacement + 4294967296, 13, false);
check(host.valueGet(replacement, 0) === 5);
check(Number.isNaN(host.valueGet(value, 0)));
host.stop();
check(!host.running() && Atomics.load(page, offset) === root);
wideRoundTrip();
console.log("Lapis segments OK");
