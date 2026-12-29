import { JSDOM } from "jsdom"

const { window } = new JSDOM("<!doctype html><body></body>", { pretendToBeVisual: true })
// jsdom has no windows of other programs: this one is in front, unless a test says otherwise.
export const front = { value: true }
window.document.hasFocus = () => front.value
for (const key of [
  "window",
  "document",
  "innerHeight",
  "innerWidth",
  "MutationObserver",
  "Node",
  "HTMLElement",
  "KeyboardEvent",
  "CompositionEvent",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
])
  globalThis[key] = window[key]

export function editable(host) {
  const node = host.querySelector('[contenteditable="true"]')
  if (!node) throw new Error("missing editor")
  return node
}

export function paste(host, text) {
  const event = new window.Event("paste", { bubbles: true, cancelable: true })
  Object.defineProperty(event, "clipboardData", {
    value: { types: ["text/plain"], files: [], getData: kind => (kind === "text/plain" ? text : "") },
  })
  return !editable(host).dispatchEvent(event)
}

// jsdom has no layout engine. Match its element geometry for DOM ranges so
// scroll requests can finish. Pixel and caret geometry run in WebKit.
if (!window.Range.prototype.getClientRects) {
  window.Range.prototype.getClientRects = () => document.body.getClientRects()
  window.Range.prototype.getBoundingClientRect = () => document.body.getBoundingClientRect()
}
// Same for scrolling: record the element an app asked to reveal.
export const revealed = []
window.Element.prototype.scrollIntoView ??= function () {
  revealed.push(this)
}
