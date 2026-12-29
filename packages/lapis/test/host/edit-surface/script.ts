import { View, Text, ref } from "../../../src/index.js";
import { renderNative } from "../../../src/native.js";
import { atomic, createEditableSurface, editable, leafId, nodeId, type SurfaceBatch } from "../../../src/edit-surface.js";
import type { TextElement, ViewElement } from "../../../src/dom/dom-types.js";
import * as D from "../../../src/host/native/session.js";
import * as I from "../../../src/host/input/input.js";
import { disposeNativeSession } from "../../../src/host/native/native.js";

function check(ok: boolean, label: string): void {
  if (!ok) throw new Error(label);
}
export function run(): void {
  const root = D.createElement(1);
  I.resetInput().root = root;
  const box = ref<ViewElement>(), first = ref<TextElement>(), last = ref<TextElement>();
  const session = createEditableSurface({ pairs: [{ open: "「", close: "」" }], keymap: [{ key: "x", mods: 0, local: false }] });
  const received: SurfaceBatch[] = [];
  const stop = session.listen(b => { received.push(b); });
  const app = renderNative(() => View({ ref: box, use: editable(session), children: [
    Text({ ref: first, children: "abc" }),
    View({ use: atomic(), children: Text({ children: "private" }) }),
    Text({ ref: last, children: "文  文" })
  ] }), root);
  I.prepareEdits();
  D.layout(root, 480, 300);
  const a = leafId(first.value!), b = leafId(last.value!);
  const field = I.textField(nodeId(box.value!))!;
  session.focus();
  const r = session.leafRects(a, 0, 1)[0]!;
  const origin = session.origin();
  const x = origin[0]! + r.x + r.width / 2, y = origin[1]! + r.y + r.height / 2;
  const target = nodeId(box.value!);
  I.pointerTrack(1).buttons = 1;
  check(field.pointer(0, x, y, 2, 0) && I.hasPointerCapture(target), "word capture");
  I.cancelPointerCapture(target);
  check(!field.pointer(1, x, y, 0, 0), "cancelled drag");
  check(field.pointer(0, x, y, 3, 0) && field.pointer(2, x, y, 0, 0) &&
    !I.hasPointerCapture(target), "line capture released");
  I.pointerTrack(1).buttons = 0;
  const p = { leaf: a, offset: 3 };
  check(session.setSelection(0, { anchor: p, head: p }), "select");
  check(session.leafRects(a, 0, 3).length > 0, "geometry");
  const space = session.caretRect({ leaf: b, offset: 2 });
  const after = session.caretRect({ leaf: b, offset: 3 });
  check(space !== null && after !== null && after.x > space.x, "consecutive spaces");
  session.bindKey("q", 0, false);
  session.setHistory(true, false);
  field.key("q", 0, "KeyQ");
  field.ime(1, "「", 0, 0, -1, -1);
  field.ime(0, "ni", 2, 2, -1, -1);
  I.editFrame(1);
  const batch = received[0]!;
  check(batch.intents[0]!.kind === "key" && batch.intents[0]!.seq === 0 &&
    batch.mutations[0]!.seq === 1, "native order across intent and mutation rows");
  check(batch.rev === 2 && batch.mutations[0]!.insert === "「」" && batch.composing?.from === 4, "composition");
  field.ime(1, "你", 0, 0, -1, -1);
  I.editFrame(2);
  check(received[1]!.mutations[0]!.insert === "你", "commit");
  D.setText(a, "abc「你」");
  check(session.commit(3), "ack");
  check(session.setSelection(3, { anchor: { leaf: b, offset: 1 }, head: p }), "reverse");
  field.key("Backspace", 0, "Backspace");
  field.key("Enter", 0, "Enter");
  field.key("x", 0, "KeyX");
  session.transfer("drop", [{ mime: "text/plain", data: "🦋" }]);
  I.editFrame(3);
  const edits = received[2]!;
  check(edits.mutations.length === 0 && edits.intents.length === 4, "structural edits");
  for (let i = 0; i < edits.intents.length; i++) check(edits.intents[i]!.seq === i, "intent order");
  const drop = edits.intents[3]!;
  check(drop.kind === "drop" && drop.items[0]!.data === "🦋", "transfer");
  session.transfer("paste", [{ mime: "text/plain", data: "界\n👩‍💻" }, { mime: "text/html", data: "<p>界</p>" }]);
  I.editFrame(4);
  const paste = received[3]!.intents[0]!;
  check(received[3]!.mutations.length === 0 && paste.kind === "paste" &&
    paste.items[0]!.data === "界\n👩‍💻" && paste.items[1]!.data === "<p>界</p>", "paste bytes");
  // Vary the untouched block. Each key must still require exactly one poll,
  // one batch, one mutation row and one UTF-16 unit at the TS boundary.
  let rev = 3, value = "abc「你」";
  for (const size of [1, 100000]) {
    D.setText(b, "字".repeat(size));
    check(session.commit(rev), "render sibling");
    const end = { leaf: a, offset: value.length };
    check(session.setSelection(rev, { anchor: end, head: end }), "reset caret");
    const polls = session.counters()[0]!;
    const count = received.length;
    for (let i = 0; i < 16; i++) {
      check(field.key("k", 0, "KeyK"), "local key");
      I.editFrame(5 + rev);
      const next = received[count + i]!;
      rev++;
      check(next.rev === rev && next.mutations.length === 1 && next.intents.length === 0, "constant batch");
      const change = next.mutations[0]!;
      check(change.leaf === a && change.from === value.length && change.to === value.length &&
        change.insert === "k", "one changed leaf");
      value += change.insert;
      D.setText(a, value);
      check(session.commit(rev), "ack key");
    }
    check(session.counters()[0]! - polls === 16 && received.length - count === 16, "constant polls");
  }
  field.ime(0, "中", 1, 1, -1, -1);
  session.composition.commit();
  I.editFrame(50);
  const committed = received[received.length - 1]!;
  check(committed.composing === null && committed.mutations[0]!.insert === "中", "unmark");
  readOnly();
  stop();
  app.dispose();
  D.remove(root);
  I.resetInput();
  disposeNativeSession();
}
/** A document that is only read is selected and copied; keys, the input method and a paste ask for nothing. */
function readOnly(): void {
  const root = D.createElement(1);
  I.resetInput().root = root;
  const box = ref<ViewElement>(), line = ref<TextElement>();
  const session = createEditableSurface({ readOnly: true });
  const received: SurfaceBatch[] = [];
  const stop = session.listen(b => { received.push(b); });
  const app = renderNative(() => View({ ref: box, use: editable(session), children: Text({ ref: line, children: "abc" }) }), root);
  I.prepareEdits();
  D.layout(root, 480, 300);
  const leaf = leafId(line.value!), field = I.textField(nodeId(box.value!))!;
  session.focus();
  check(session.setSelection(0, { anchor: { leaf, offset: 1 }, head: { leaf, offset: 3 } }), "select to read");
  field.key("k", 0, "KeyK");
  field.key("Backspace", 0, "Backspace");
  field.ime(1, "x", 0, 0, -1, -1);
  session.transfer("paste", [{ mime: "text/plain", data: "x" }]);
  I.editFrame(60);
  check(received.every(b => b.mutations.length === 0 && b.intents.length === 0), "a read-only document is not edited");
  check(session.commit(0) && session.leafRects(leaf, 0, 3).length > 0, "a read-only document is shown");
  stop();
  app.dispose();
  D.remove(root);
}
