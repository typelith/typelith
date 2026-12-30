# @typelith/loro

Loro documents (a CRDT), native in compiled programs and WebAssembly on the Web.

## Install

```sh
npm install @typelith/loro@latest
```

`lith`, the Typelith toolchain, compiles it: [Getting started](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#installation) says how to install it.

## Example

```ts
// src/main.ts
import { LoroDoc } from "@typelith/loro";

const doc = new LoroDoc();
doc.getText("body").insert(0, "native");
console.log(doc.getText("body").toString());
```

It prints `native`.

## Platforms

Native programs are built and run from npm on Linux and macOS, and a Vite build takes the package. Android, iOS and Windows are not tested from npm.

## With the editor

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

