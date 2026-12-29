import { EditKind } from "../../packages/lapis/src/host/protocol/ui-commit.gen.js";
import { mask, singleLine } from "../../packages/lapis/src/text-input/filters.js";
import { NativeWindowSession } from "../../packages/lapis/src/host/native/native.js";

// Cross both the signed and unsigned word boundaries on the same slots.
export function wideRoundTrip(): void {
  const session = new NativeWindowSession();
  const host = session.compositor;
  host.start(32, 32, 0, 0, 8192);
  const root = host.createElement(1);
  const old = host.createElement(1);
  let node = old;
  for (let i = 0; i < 256; i++) {
    host.removeNode(node);
    node = host.createElement(7);
  }
  if (node !== old + 4294967296 || host.valid(old) || host.valid(node + 0.5) || !host.valid(node)) throw new Error("node ABA");
  session.segments.insert(root, node, 0);
  if (session.compositor.parent(node) !== root) throw new Error("wide insert");
  host.beginScene(root);
  host.layout(root, 32, 32);
  host.generateScene();
  const seq = host.commit();
  host.step(16);
  if (!session.segments.readPresented(node, session.presentedWindow) ||
      session.segments.appliedSceneSeq !== seq ||
      session.segments.readPresented(old, session.presentedWindow)) throw new Error("presented ABA");
  // While the compositor thread writes a frame (an odd version), the frame before it is read.
  const control = new Uint32Array(host.presentedControl());
  Atomics.add(control, 0, 1);
  session.presentedWindow.fill(0);
  const during = session.segments.readPresented(node, session.presentedWindow) && (session.presentedWindow[0]! & 1) !== 0;
  const gone = session.segments.readPresented(old, session.presentedWindow);
  Atomics.sub(control, 0, 1);
  if (!during || gone) throw new Error("presented while a frame is written");
  const oldValue = host.valueCreate(0, 0);
  let value = oldValue;
  for (let i = 0; i < 256; i++) {
    host.valueRelease(value);
    host.commit();
    host.step(16);
    value = host.valueCreate(i, 0);
  }
  host.commit();
  host.step(16);
  host.valueSet(oldValue, 1, false);
  if (value !== oldValue + 4294967296 || host.valueGet(value, 0) !== 255 ||
      !Number.isNaN(host.valueGet(oldValue, 0))) throw new Error("value ABA");
  // Three texts of one transaction: long strings end anywhere in a packet, other rows between them.
  const texts = [host.createText(""), host.createText(""), host.createText("")];
  const payload = "x".repeat(16000) + "😀" + "y".repeat(60000);
  const payloads = [payload, "", "z" + "中😀".repeat(20000)];
  for (let i = 0; i < 3; i++) {
    session.segments.text(texts[i]!, payloads[i]!);
    for (let n = 0; n < 2000; n++) session.segments.mask(node, n);
  }
  const compositor = session.compositor;
  for (let i = 0; i < 3; i++) if (compositor.nodeText(texts[i]!) !== payloads[i]!) throw new Error("chunked text " + i);
  const text = texts[0]!;
  session.segments.edit(EditKind.Attach, node, 0, 0, text);
  session.segments.configure(node, false, false, false, false,
    [mask("#".repeat(45000)), singleLine()], 20);
  session.segments.traits(node, ["passwordRules", payload + "\u001e\u001f", "type", "password"]);
  session.dispose();
}
