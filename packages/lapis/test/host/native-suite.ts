// The native fixtures that need nothing from their own link: one compile of the UI for all of them (native-cases.ts).
import { runCases } from './native-cases.js';
import { lists } from './native-lists.js';
import { components } from './native-components.js';
import { run as form } from './native-form.js';
import { run as modal } from './native-modal.js';
import { run as props } from './native-props.js';
import { largeFrames } from './native-large-frame.js';
import { wheels } from './native-wheel.js';
import { run as drag } from './native-drag.js';
import { run as elements } from './native-elements.js';
import { run as forwarding } from './native-forwarding.js';
import { run as pointerDetail } from './native-pointer-detail.js';
import { run as popup } from './native-popup.js';
import { run as moves } from './native-moves.js';
import { cancelled, run as press, tall } from './native-press.js';
import { run as predicates } from './native-predicates.js';
import { run as textareaWrap } from './native-textarea-wrap.js';
import { run as touchSelection } from './native-touch-selection.js';
import { semantics } from './native-semantics.js';
import { run as typing } from './native-typing.js';
import { run as focusBack } from './native-focus-back.js';
import { run as exitGone } from './native-exit-gone.js';
import { run as window } from './native-window.js';
import { run as windowScope } from './native-window-scope.js';
import { run as unmount } from './component-unmount.js';
import { run as surface } from './surface.js';
import { run as editSurface } from './edit-surface/script.js';
import { run as editFields } from './edit-surface/fields.js';

await runCases({
  ...lists,
  ...components,
  'Form: Enter submits from a single-line field, activates a focused button and breaks a line in a TextArea': form,
  'a modal open in the first frame blocks the page: Tab, Enter and the accessibility tree; closing it gives the page back': modal,
  'destructured props follow the caller: defaults, aliases, rest, handlers, one mount': props,
  ...largeFrames,
  ...wheels,
  'native Element listeners, contains() and imperative portal() handles': elements,
  'native event forwarding exposes pointer, keyboard, focus and wheel fields; duplicate handlers and exit suppression': forwarding,
  "a pen sample's pressure, size, pointer id and type reach the native PointerEvent": pointerDetail,
  'native context anchors and headless menu refusal through the managed binding': popup,
  'an editor takes a press whose handler rendered its text again': press,
  'an editor taller than the window takes the focus without a scroll': tall,
  'an element that a value moves is measured, hit and hovered where it is shown': moves,
  'a touch that is taken away is heard to end, though what it pressed was rendered again': cancelled,
  'a drag goes on when the element under its press is rendered again': drag,
  'attribute predicates: PRED_BY_ATTR rows by attribute id, incremental per-attribute updates': predicates,
  ...semantics,
  'native type sends one key per Unicode code point, including ZWJ sequences': typing,
  'a word longer than its line breaks in a TextArea: a placeholder and what is typed': textareaWrap,
  'native Window follows run metrics; Portal layers stack in Rust order and modal blocks hits and focus': window,
  'a page that is back has its focus again; a text field only after a key': focusBack,
  'content that is taken away by the one who hears that it lost the focus is gone at once': exitGone,
  'a listener of the window keys and a timer of interaction() are in the window': windowScope,
  'component mount/unmount pressure returns session handles and Rust nodes to baseline': unmount,
  'renderNativeTest drives production layout, hit testing, input and disposal': surface,
  'a finger selects static text: long press, handles, bar, edge scroll, and who wins a press': touchSelection,
  'native editable root batches, IME and intents': editSurface,
  'native Input and TextArea retain selection and history across typing frames': editFields,
});
