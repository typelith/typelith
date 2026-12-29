# Editor contract

The same scenarios run on the Web and the native editor, and the traces must be equal. A host implements `Driver` of `protocol.ts` and calls `runContract` of `run.ts`, which emits one JSON line per scenario.

```sh
node packages/lapis-editor/test/contract/compare.mjs web.jsonl native.jsonl
```
