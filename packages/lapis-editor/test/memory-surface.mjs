export const cls = x => x, expression = x => x, For = x => x
export const ErrorBoundary = x => x
export const Text = props => {
  props.ref?.({})
  return props
}
export const Image = Text, View = Text
export const a11y = () => () => {}, editable = a11y, atomic = a11y, interactive = a11y
export const leafId = () => leafId.next++
leafId.next = 1
export const nodeId = leafId
export function createEditableSurface(options) {
  return {
    options,
    listen(emit) { this.emit = emit; return () => {} },
    flush() {},
    composition: { commit() {} },
    commit: () => true,
    setSelection: () => true,
    setHistory(...values) { this.history = values },
    bindKey() {},
    pairsEnabled() {},
    selectionVisible() {},
    caretRect: () => null,
    origin: () => [3, 4],
  }
}
