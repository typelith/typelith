import { Input, TextArea, ref } from "../../../src/index.js";
import type { Element, InputElement, ScrollElement } from "../../../src/dom/dom-types.js";
import { renderNativeTest } from "../../../src/testing.js";

function fields(multiline: boolean): void {
  const field = ref<InputElement>();
  const app = renderNativeTest(() => multiline ? TextArea({ref: field}) : Input({ref: field}),
    { width: 120, height: 60 });
  try {
    app.frame();
    const el = field.value!;
    el.focus();
    app.frame();
    let value = "";
    for (let i = 1; i <= 200; i++) {
      app.press("k");
      app.frame();
      value += "k";
      if (el.value !== value || el.selectionEnd !== i) throw new Error("field key " + i);
    }
    app.press("Backspace");
    app.frame();
    value = value.slice(1);
    app.ime.compose("ni").commit("你");
    app.frame();
    if (el.value !== value + "你") throw new Error("field composition");
    app.ime.command("undo:");
    app.frame();
    if (el.value !== value) throw new Error("field undo");
    app.ime.command("redo:");
    app.frame();
    el.blur();
    if (el.value !== value + "你") throw new Error("field redo after blur");
  } finally {
    app.dispose();
  }
}

/** A text area that may not grow any more shows the line that is written, and lets the user look elsewhere until the caret moves. */
function tall(): void {
  const field = ref<InputElement>();
  const app = renderNativeTest(() => TextArea({ ref: field, style: { height: 60, width: 200 } }), { width: 240, height: 200 });
  try {
    app.frame();
    const el = field.value!, at = (): number => { app.frame(); app.frame(); return (el as Element as ScrollElement).scrollTop; };
    el.focus();
    for (let i = 0; i < 12; i++) { app.press("k"); app.press("Enter"); }
    const end = at();
    if (end <= 60) throw new Error("the last line is not in view: " + String(end));
    el.scrollTo(0, 0);
    if (at() !== 0) throw new Error("pulled back to the caret");
    app.press("k");
    if (at() !== end) throw new Error("writing on does not show the line: " + String(at()));
    el.setSelectionRange(0, 0);
    if (at() !== 0) throw new Error("the first line is not in view: " + String(at()));
    el.value = "";
    if (at() !== 0) throw new Error("an emptied box stays scrolled");
  } finally {
    app.dispose();
  }
}

export function run(): void {
  tall();
  fields(false);
  fields(true);
}
