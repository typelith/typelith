# @typelith/loro

Loro documents (a CRDT) for the block editor `@lapisui/editor`, with storage in SQLite. Natively the package
uses the Rust library through `lith:native:loro`, elsewhere the WASM of `loro-crdt`.
Use one LoroDoc per document. `@typelith/loro/editor` reads and writes its structured content:

```ts
function readEditor(doc: LoroDoc, schema: Schema): Doc | null
function writeEditor(doc: LoroDoc, node: Doc, schema: Schema): void
function loroSyncPlugin(doc: LoroDoc, now?: () => number, read?: Doc): SyncPlugin
interface SyncPlugin extends Plugin<never> {
  attach(view: EditorView | null): void
  readonly visits: number
}
```

Read before the editor is mounted. Include the plugin in options.plugins, pass the view to
plugin.attach in the attachment callback of the Editor, and call attach(null) on detach.
readEditor accepts only a document with schemaVersion 1.

`@typelith/loro/store` provides LoroStore, Draft and Autosave.
Draft.save(data) ends a group. Draft.save(data, true) is automatic.
Call Draft.noteEdit(at) on every edit (milliseconds) to group by input gaps
below one second even across a two-second timer flush. Autosave.changed()
does this automatically. Without edit notifications the save time is used.
Draft.endGroup() closes the group even without a new revision. LoroStore.versions(id)
returns every version, including continuedFrom (previous seq or null).
LoroStore.history(id) returns the grouped timeline. Use replay for every update.
For timer ownership use new Autosave(draft, projection, onError), call changed()
on edits and flush() before switching, history, restore or close. A thrown flush
means that the changes are not saved: do not go on. An application with a timer of its own calls save directly.

## Tests

`node --test packages/loro/test/*.test.mjs` from the repository root, with the Loro archive installed. The tests with a mounted editor also need the Lapis archive.
