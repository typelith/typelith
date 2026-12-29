// The runner edits only this function in a disposable copy. Keep the center
// pixel opaque and unfiltered so the drawable identifies the actual revision.
import { getNativeSession } from "../../../packages/lapis/src/host/native/native.js";
import { EVENT_FRAME } from "../../../packages/lapis/src/host/protocol/presented.js";

function red(): number {
  return 32;
}

function main(): void {
  const session = getNativeSession();
  const host = session.compositor;
  let previous = -1;
  let pending = -1;
  function update(): void {
    const value = red();
    if (value === previous) return;
    previous = value;
    host.setPaint(1, value * 16777216 + 0x4080ff, 0);
    pending = host.commit();
  }
  host.startNotified(320, 240, 1, 0x101010ff, 1024, () => {
    host.acknowledge();
    // Diagnostic only: Frame carries the sequence of the applied transaction.
    for (let kind = session.nextEvent(); kind !== 0; kind = session.nextEvent()) {
      if (kind === EVENT_FRAME && session.eventRing[session.eventAt + 3] === pending) {
        console.error("LAPIS_COMMIT " + previous);
        pending = -1;
      }
    }
    update();
  });
  host.create(1);
  host.setRoot(1);
  host.setBox(1, 0, 0, 320, 240);
  update();
}
main();
