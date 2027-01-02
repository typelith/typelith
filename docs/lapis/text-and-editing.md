# Text and editing

This document covers text layout limits, text input and input methods, the edit core (`crates/lapis-edit`) and the block editor (`packages/lapis-editor`). It is for contributors to text input and for authors of editors.

## Text in the UI

- Adjacent string children of one element form one line box, so whitespace and line breaking behave as in a browser.
- A `Text` inside a `Text` is an inline span with its own color, weight, style and decoration. `Link` is a span with link semantics.
- There is no line break element. Use `"\n"` with `whitespace-pre-line`.
- Native layout is left to right. Right-to-left scripts are not drawn correctly, and the paragraph direction cannot be set. Caret, selection and hit testing follow the Unicode bidirectional algorithm, so they can disagree with the glyphs. The Web uses the browser's layout.

## Input fields

`<Input>` and `<TextArea>` are controlled (`value` with `onInput`) or uncontrolled (`defaultValue`). Native hosts cannot cancel `beforeinput`. To reject input synchronously, use `filter`:

| Filter | Effect |
| --- | --- |
| `maxLength(n)` | At most n UTF-16 code units, not counting the composition |
| `charset(…)` | Digits, decimal, hex, ASCII or a character class |
| `letterCase(…)` | Case transform |
| `mask(pattern)` | `#` digit, `A` letter, `*` any, other characters literal |
| `singleLine` | Newlines become spaces |

The Web host applies the same rules in `packages/lapis/src/text-input/filters.ts`. The order is single line, charset, case, mask, length. Keep both implementations in step.

## Edit core

`lapis-edit` is pure Rust with `forbid(unsafe_code)`. It is shared by every native platform and by headless tests.

`EditCore` holds one field: UTF-16 text, selection, composition range, revision, operation log, filters and undo history. Every incoming offset is clamped to the text and aligned to a grapheme cluster boundary.

### Where the state lives

While a field has a session, the authoritative state lives on the platform main thread. Input method callbacks must be answered synchronously, so they cannot wait for TypeScript. Without a session, it lives on the UI worker.

```
platform IME -> EditCore (main) --DeltaBatch--> TypeScript (UI worker)
                              <--Rewrite(base_rev), SetSel--
```

- Deltas are batched per run loop turn. The full text is never resent.
- A rewrite from TypeScript names the revision it was computed from. The core transforms it over the newer operations. An operation entirely before the range shifts it; an operation entirely after leaves it; an overlap is a conflict.
- Platform calls that can re-enter (such as AppKit's `discardMarkedText`) are recorded as effects and run after the lock is released. Calling them under the lock deadlocks.

A process has one session table (`session.rs`). Each window has its own text context, so two windows do not share input method state.

### Key routing and barriers

`edit_route.rs` routes keys on Linux, Android and Windows; `native/macos.m` does the same on macOS. A key goes to TypeScript first, runs as an editing command, or goes to the input method.

Input that may move focus or the caret on the TypeScript side (shortcut, Tab, Enter, Escape, pointer press) is followed by a barrier. Later keys wait until TypeScript has answered, so typing cannot land in the wrong place. Typed text sets no barrier. An application that does not answer within 10 seconds gets the waiting input anyway, in order.

## Platform bridges

| Platform | Interface | Source |
| --- | --- | --- |
| macOS | `NSTextInputClient` | `lapis-host/native/macos.m`, `lapis-edit/src/surface.rs` |
| iOS | `UITextInput` | `lapis-host/native/ios_text_input.m`, `lapis-edit/src/ios.rs` |
| Android | `InputConnection`, autofill virtual structure | `lapis-host/src/android/ime/`, `android/.../LapisSurfaceView.java` |
| Windows | TSF, with IMM32 when TSF does not activate | `lapis-host/src/windows/tsf.rs`, `imm.rs` |
| Linux | Wayland `text-input-v3`, X11 XIM, xkb compose | `lapis-host/src/linux/` |
| Web | The browser's own inputs | `packages/lapis/src/host/web/web-input.ts` |

The input method is off in password fields on Linux and Windows. On Android the soft keyboard stays connected, with the password input type and `IME_FLAG_NO_PERSONALIZED_LEARNING`, so keeping the password out of its dictionary is left to the keyboard. A password must never reach the input method's dictionary; keep this when adding a platform path.

## Rich documents

`lapis-edit/src/rich` represents a whole document as one UTF-16 input method document. Block breaks and object replacement characters have positions, but no editable leaf owns them. `@lapisui/core/edit-surface` exposes the matching editable host (`createEditableSurface`, `editable`, `interactive`, `atomic`) to TypeScript.

## Block editor

`@lapisui/editor` is one TypeScript kernel on all platforms. A thin platform layer maps it to the native editable surface or to a `contenteditable` DOM root.

| Part | Contents |
| --- | --- |
| `src/api` | Schema, document model, state, transactions, view and extension types |
| `src/core` | Transforms, history, decorations, paste, view, virtualization |
| `src/extensions` | Paragraph, heading, marks, lists, task and toggle lists, quote, callout, code block, table, rule, image, slash menu |
| `src/native`, `src/web` | Platform surfaces |

```ts
import { Window } from "@lapisui/core";
import { editor } from "@lapisui/editor";

const schema = editor.schema(spec);
const doc = schema.doc(blocks);
Window.open(() => editor.Editor({ schema, doc, now: () => Date.now() }, (view) => { /* keep the view */ }), options);
```

The exact signature is `EditorAPI` in `packages/lapis-editor/src/api/index.ts`.

Rules of the design:

- TypeScript is the only writer of the document. The native side does not edit the model. The exception is uncommitted composition text, which is echoed in the leaf and produces one transaction on commit.
- The native side answers input method queries from a read-only mirror of what TypeScript last committed.
- Every change is a `Transaction` of `Step`s with a mapping. `meta.origin` separates typing, composition, paste, command, remote, restore, proposal, undo and redo. Remote changes are not added to history, and history maps them through its inverses.
- Extensions add nodes, marks, node views, keymaps, input rules, slash items and plugins. Node names are not built into the kernel.
- Children are stored in chunks of 32 and block heights in a prefix sum index, so large documents do not copy a flat array per edit and can render only a window (`viewport`, `setViewport`).
- A block that cannot be drawn keeps its content; `brokenBlock` supplies the placeholder.

## Tests

`crates/lapis-edit` replays scripted platform callback sequences (`tests/support/script.rs`) and uses a virtual platform that plays the main thread. Editor tests are in `packages/lapis-editor/test`; a gate tier runs a randomized edit test with a printed seed.
