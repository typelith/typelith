// The compile-time DX checks' diagnostics, shared by the native macro (macro/dx-checks.ts) and the Web transform
// (transform.ts) so both hosts report the same code and text. No imports: the Web transform must not load the compiler SDK.
export interface DxWarning { readonly code: "TSS0019" | "TSS0020"; readonly message: string }
export const dxMessages = {
  and: { code: "TSS0019", message: "`cond && <X/>` rebuilds the subtree whenever the condition changes; write <Show when={cond}><X/></Show>" },
  cond: { code: "TSS0019", message: "`c ? <A/> : <B/>` rebuilds the subtree whenever the condition changes; write <Show when={c}><A/><Else><B/></Else></Show>" },
  map: { code: "TSS0019", message: "`items.map(x => <X/>)` rebuilds every row whenever the array changes; write <For each={items}>{x => <X/>}</For>" },
  currentTarget: { code: "TSS0020", message: "`currentTarget` is null once the dispatch returns; read it synchronously in the handler (`const el = e.currentTarget`) and use `el` later" },
} as const;
/** (Error, dev and release): a class token assembled at run time is not in the release style table. */
export const dynamicClassMessage = "class: a template literal with ${…} assembles the class at run time, and release has no such class; write complete tokens (active ? 'bg-blue-500' : 'bg-red-500', or an array of them) or a style={{ … }} value";
/** (Error): <Show> / <Switch> structure. */
export const controlMessages = {
  elseOutside: "<Else> must be the last child of <Show> or <Switch>",
  elseNotLast: "<Else> must be the last child of its <Show> / <Switch>",
  elseRepeated: "a <Show> / <Switch> takes one <Else>",
  retiredFallback: "the fallback prop has been removed from <Show> and <Switch>. Use a trailing <Else>",
  switchChild: "the children of <Switch> are <Match> elements and an optional last <Else>",
} as const;
