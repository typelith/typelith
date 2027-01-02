// The window typing-e2e.mjs types into: several text areas, the shortcuts and buttons that move the focus between them,
// and shortcuts that keep this thread busy, wait for ever or destroy the field. Prints every field's text once "stop" exists
// and no more input comes.
import { For, TextArea, View, Window, type TextAreaElement } from "@lapisui/core";
import { Button } from "@lapisui/primitives/button";
import { signal } from "@lapisui/core/signals";
import * as process from "lith:process";
import { existsSync } from "lith:fs";

const out = process.env["LITH_E2E_OUT"] ?? ".";
const docs = signal<number[]>([1]);
const fields = new Map<number, TextAreaElement>();
const texts = new Map<number, string>();
let made = 1, active = 1;
/** Turns of this thread since the last input. */
let quiet = 0;

function focus(id: number): void {
  active = id;
  fields.get(id)?.focus();
}
function busy(ms: number): void {
  const t = performance.now();
  while (performance.now() - t < ms) { /* the thread is busy */ }
}
function shortcut(key: string): void {
  quiet = 0;
  switch (key) {
    case "n": docs.value = [...docs.value, ++made]; queueMicrotask(() => focus(made)); break;
    case "w": {
      const gone = active;
      docs.value = docs.value.filter(d => d !== gone);
      queueMicrotask(() => focus(docs.value[docs.value.length - 1]!));
      break;
    }
    case "j": busy(5000); break;
    case "k": busy(60); break;
    // Like a system dialog that stays open: the handler has not finished, but the thread is free.
    case "o": void (async () => { await new Promise(() => {}); })(); break;
  }
}

function App() {
  return <View class="w-full h-full p-2 flex flex-col gap-2 bg-white" onKeyDown={(e) => { if (e.ctrlKey) shortcut(e.key); }}>
    <View class="flex flex-row">
      <For each={docs.value}>{(d: number) => <Button class="w-6 h-6 bg-sky-500" onClick={() => focus(d)} />}</For>
    </View>
    <For each={docs.value}>{(d: number) =>
      <TextArea ref={(el) => { fields.set(d, el); }} class="h-6 shrink-0" onInput={(e) => { quiet = 0; texts.set(d, e.currentTarget.value); }} />}</For>
  </View>;
}

Window.open(App, { width: 620, height: 460 });
setTimeout(() => { focus(1); console.log("ready"); }, 300);
setInterval(() => {
  // Everything sent has arrived when nothing more comes for 30 turns, however slow the machine is.
  if (++quiet < 30 || !existsSync(out + "/stop")) return;
  console.log("docs " + JSON.stringify(docs.value.map(d => [d, texts.get(d) ?? ""])));
  process.exit(0);
}, 50);
