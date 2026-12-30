// An editor in a jsdom page.
import { JSDOM } from "jsdom"

export const { window } = new JSDOM("<!doctype html><body></body>", { pretendToBeVisual: true })
for (const key of ["window", "document", "innerHeight", "innerWidth", "MutationObserver", "Node", "HTMLElement", "KeyboardEvent",
  "CompositionEvent", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"])
  globalThis[key] = window[key]
// There is no layout here: ranges get the rectangle of the body.
window.Range.prototype.getClientRects = () => document.body.getClientRects()
window.Range.prototype.getBoundingClientRect = () => document.body.getBoundingClientRect()
window.Element.prototype.scrollIntoView = () => {}

const { render } = await import("@lapisui/core")
export const { editor } = await import("@lapisui/editor")
export const settle = () => new Promise(resolve => setTimeout(resolve, 35))

/** Opens `doc` with the focus and `selection`, gives it to `run`, and closes it. */
export async function open(schema, doc, selection, run) {
  const host = document.body.appendChild(document.createElement("main"))
  let view
  const inputs = []
  const app = render(() => editor.Editor({ schema, doc, selection, now: () => 1, plugins: [{
    key: "log", handleInput: (_, input) => (inputs.push([input.type, input.text]), false),
  }] }, v => { if (v) view = v }), host)
  try {
    view.focus()
    await settle()
    // Unlike a browser, jsdom puts the caret at the start when an element gets the focus.
    view.dispatch(view.state.tr({ origin: "command", time: 1 }).setSelection(selection))
    await settle()
    await run({ view, inputs, dom: host.querySelector("[data-lapis-editor]"),
      text: () => view.state.doc.textBetween(0, view.state.doc.contentSize, "|", () => "") })
  } finally {
    await app.dispose()
    host.remove()
  }
}
