// The window rich-e2e.mjs types into: an editor with a paragraph and a table. Ctrl+K keeps this thread busy.
// Prints the document as it changes, and the result once "stop" exists and nothing has changed it for a while.
import { View, Window, cls } from "@lapisui/core";
import { composeExtensions, editor, type Doc, type EditorView } from "@lapisui/editor";
import { paragraphExtension, tableExtension } from "@lapisui/editor/extensions";
import * as process from "lith:process";
import { existsSync } from "lith:fs";

const out = process.env["LITH_E2E_OUT"] ?? ".";
const pause = 200;
const kit = composeExtensions([paragraphExtension(), tableExtension()]);
const { schema } = kit;
const rowClass = String(cls("flex flex-row w-full")), cellClass = String(cls("flex-1 min-h-6 px-1 border border-black"));
const cell = () => schema.node("table_cell");
const row = () => schema.node("table_row", {}, [cell(), cell(), cell()]);
let view: EditorView | undefined, last: Doc | undefined, quiet = 0;

// The program does nothing for 12 s when it first sees this key.
let stuckAt = process.env.LITH_E2E_STUCK ?? "";
const text = (doc: Doc) => doc.textBetween(0, doc.contentSize, "|", (n) => n.type === "hard_break" ? "/" : "*");
function busy(ms: number): void {
  const t = performance.now();
  while (performance.now() - t < ms) { /* the thread is busy */ }
}
function App() {
  return <View class="w-full h-full p-2 bg-white" onKeyDown={(e) => {
    quiet = 0;
    if (e.ctrlKey && e.key === "k") busy(pause);
    if (e.key === stuckAt) {
      stuckAt = "";
      busy(12000);
    }
  }}>
    {editor.Editor({
      ...kit,
      nodeClass: (n) => n.type === "table_row" ? rowClass : n.type === "table_cell" ? cellClass : "",
      now: Date.now,
      doc: schema.doc([schema.node("paragraph"), schema.node("table", {}, [row(), row()]), schema.node("paragraph")]),
      selection: { type: "text", anchor: 1, head: 1 },
    }, (v) => { view = v ?? view; })}
  </View>;
}

Window.open(App, { width: 620, height: 460 });
setTimeout(() => { view!.focus(); console.log("ready"); }, 300);
setInterval(() => {
  const doc = view!.state.doc;
  if (doc !== last) {
    last = doc;
    quiet = 0;
    console.log("now " + text(doc));
  }
  if (++quiet < 20 || !existsSync(out + "/stop")) return;
  const { selection } = view!.state;
  console.log("doc " + JSON.stringify([
    text(doc),
    selection.type === "text" ? [selection.anchor, selection.head] : selection.type,
  ]));
  process.exit(0);
}, 50);
