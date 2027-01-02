# @lapisui/core

The components, elements and hosts of Lapis UI: the same program draws a native window, or a page on the Web.

## Install

```sh
npm install @lapisui/core@latest @lapisui/compiler@latest
```

JSX needs `@lapisui/compiler` on both targets. For native programs, [Getting started](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#installation) says how to install `lith`; `lith init app --template lapis` writes a project.

## Example

```tsx
// src/main.tsx
import { Text, Window } from "@lapisui/core";

const win = Window.open(() => <Text>Hello</Text>, { width: 480, height: 320 });
await win.closed;
```

## Platforms

Built from npm on Linux and macOS, and for the Web with Vite. Android and iOS apps are not tested from npm. Windows: not supported yet, planned.

## Entries

This is the reference of the API of this package and of `@lapisui/primitives`. Start with the [overview](https://github.com/typelith/typelith/blob/main/docs/lapis/overview.md); classes, themes and variants are in [styling](https://github.com/typelith/typelith/blob/main/docs/lapis/styling.md), signals in [SIGNALS.md](https://github.com/typelith/typelith/blob/main/packages/lapis/SIGNALS.md). Its only run-time dependency is `@typelith/bindgen-runtime` for `PlatformError`.

| Entry | Contents |
| --- | --- |
| `@lapisui/core` | Everything below unless another entry is named |
| `@lapisui/core/signals` | Signals, effects, scopes, tracked collections. `@lapisui/core` does not re-export them |
| `@lapisui/core/motion`, `@lapisui/core/svg` | Motion values and SVG shapes |
| `@lapisui/core/testing` | `renderTest` with an in-memory host, `renderNativeTest` with the native layout and compositor |
| `@lapisui/core/web` | Types of lowercase HTML tags, and `registerWebClasses` / `registerWebFonts`. It extends the JSX types of the whole program, so give Web files their own tsconfig |
| `@lapisui/core/jsx-runtime`, `@lapisui/core/compiler-runtime` | For the code that the compiler generates |

## API

| Export | Behavior |
| --- | --- |
| `Window.open(view, options?): Window`, `Window.open(options?): Window` | Opens a window (800 × 600 by default on desktop, a root element in `document.body` on the Web, or a same-origin Web popup when called without a view). `await win.opened` waits for the platform window (or rejects with `PlatformError`), `win.close()` closes it, and `await win.closed` settles when it has closed. |
| `render(fn, target, options?): App` | Mounts into an existing element `target` (a DOM element on the Web or a native Lapis element); options takes a theme object, initial window data (`window`) and `links: { activate(href) { … } }`, which takes over link clicks that were not cancelled. App has `refresh()`, `dispose()` / `using` (removes the tree at once, no exit animations) and `await using` (waits for async cleanup). |
| `requestAnimationFrame(callback): number` | Run the callback once with the next frame's time in milliseconds and return a handle. |
| `cancelAnimationFrame(handle)` | Cancel a pending frame callback. |
| `View`, `Text`, `Image`, `Icon`, `Input`, `TextArea`, `Scroll`, `Link`, `Path` | Element functions, see "Elements". There is no built-in Button; `@lapisui/primitives` has one. |
| `Show({when, keyed?, exitMode?, onExited?, children})` | Shows children while `when` is truthy. A function child receives a signal of the value; with `keyed` a changed value mounts it anew. A trailing `<Else>` is shown otherwise. |
| `Switch({exitMode?, children})`, `Match({when, keyed?, children})`, `Else` | The first truthy Match, else the trailing `<Else>`. Match must be a direct child. |
| `For({each, by?, where?, exitMode?, onExited?, children})` | One row per item. Rows are matched by identity and children receives the item; with `by` they are matched by its value and children receives a read-only signal of the item, which is updated in place. The second argument is a read-only index signal. `where` filters. A `tracked.Array` updates from its change records. Duplicate keys pair in row order. |
| `Presence({present, exitMode?, onExited?, children})` | Keeps its child mounted while it leaves. A function child receives a signal of the phase: `closed`, `starting`, `open`, `ending`. |
| `Await({of, pending?, catch?, exitMode?, children})` | of is a PromiseLike or AsyncComputed. children receives a signal of the value and a read-only pending signal. |
| `Suspense({fallback, children})` | Covers the first display of a subtree. |
| `Portal({target?, modal?, children})`, `portal(fn, {target?, modal?})` | See "Overlays". |
| `ErrorBoundary({fallback, children})` | fallback receives `(error, reset)`. Catches mount and effect errors below it; reset mounts the children again. Errors in fallback go to the outer boundary. |
| `createContext(default): Context<T>` | `Context.value` reads the nearest Provider. Provider takes a value and children; subtrees created later still find it. |
| `ref<T>(): Signal<T \| undefined>` | Set in the same batch after insertion, cleared after removal. A `(el: T) => void` callback works too; it never receives undefined. |
| `onMount(fn)`, `refresh()` | Run a function after the component mounts; rebuild every mounted root. |
| `exit(fn, { onDone, onCancel }?)` | Attachment for exit work. fn may return a PromiseLike. |
| `drag`, `swipe`, `pinch`, `press` | Gesture attachments. |
| `a11y`, `contextMenu`, `focusWithin`, `avoidKeyboard`, `back` | Attachments for accessibility, context menus, focus within a subtree, the soft keyboard and back navigation. |
| `Window`, `PlatformError`, `Theme` | Window instances, static getters of the current window and the theme, see "Window". |
| `variants`, `cls` | Recipes and checked class values, see [styling](https://github.com/typelith/typelith/blob/main/docs/lapis/styling.md). |
| `setLanguage(tag)` | Language the app displays (BCP 47, such as `zh-Hans`), shared by all windows; an empty string follows the system again. CJK glyph choice (Linux, Android), the screen reader language (Linux) and `<html lang>` (Web) follow. `@typelith/i18n/lapis` calls it. |
| `NavigationStack`, `Single`, `Sheet`, `ListDetail` | See "Navigation". |
| `VirtualList`, `RecycleList` | See "Long lists". |
| `ResizeObserver` | observe / unobserve / disconnect; the callback receives `{target, contentRect}[]` and the observer. Targets must be elements of this library. One frame delivers at most four rounds, without a loop error. It does not replace the browser's global. |

A Child is a node, a string or number, a boolean, null, undefined, or a read-only array of these. A Signal is not a Child.

## Elements

| Element | Web | Own props and events |
| --- | --- | --- |
| View | div | — |
| Text | span | — |
| Image | img | src, alt; onLoad, onError |
| Icon | svg | name (required), size; the Lucide icons that the compiler bundles |
| Link | a | href, disabled |
| Path | svg | See the types |
| Input | input | value, defaultValue, type, placeholder, disabled, readOnly, maxLength, autofocus, inputMode, enterKeyHint, autoComplete, autoCapitalize, autoCorrect, spellCheck, passwordRules, filter; onBeforeInput, onInput, onChange, onComposition{Start,Update,End}, onSelectionChange, onCopy, onCut, onPaste |
| TextArea | textarea | as Input without type, plus rows |
| Scroll | div + overflow:auto | horizontal; onScroll; scrollX / scrollY (bound both ways to a MotionValue; containers bound to the same value scroll together) |

Common props are class, style, ref, use, id, role, tabIndex, aria-label, aria-hidden, children and the events onClick, onPointerDown/Move/Up/Enter/Leave/Cancel, onKeyDown/Up, onFocus, onBlur and onWheel. Double and long press are `use={press({...})}`. Event names of components are verbs such as onChange or onSelect and pass domain values. `on*` props are not reactive.

Events bubble along the element tree. Each handler runs in its own batch and its reads are not tracked. `currentTarget` has the element's type and is null once the dispatch has returned. Elements support focus / blur, measuring, scrolling, pointer capture, `contains`, `addEventListener` / `removeEventListener`; inputs have value / selectionStart / selectionEnd. document, tagName, style and innerHTML are not exposed, and the element interfaces cannot be used with instanceof.

A controlled input is value + onInput, an uncontrolled one defaultValue. beforeinput cannot be cancelled natively; reject synchronously with `filter={[…]}` ([text](https://github.com/typelith/typelith/blob/main/docs/lapis/text-and-editing.md)).

Width and height in class and style are of the whole box, padding and border included. On the Web the generated CSS sets `box-sizing: border-box` for elements of this library (`data-lapis`) in the `lapis-base` layer, which any page rule can override. zIndex orders siblings and creates no separate stacking context on either host. `overflowAnchor: 'end'` becomes auto on the Web. A style object literal takes no spread and no computed keys; `--xxx` custom properties are not supported.

### Attachments and gestures

`use={attachment}` or `use={[a, b]}` takes `(el: E) => void`. Each attachment runs in its own child scope and cleans up with defer. It is attached again when a signal read by the expression changes; the body of the attachment is not tracked. Attaching again starts the old async cleanup without waiting for it. Read the signals `exit` needs inside the callback; the compiler warns about a `.value` read outside the function literal.

```tsx
<View use={drag({axis:'x', threshold:8, onMove:s => x.value=s.dx})}/>
<View use={pinch({onMove:s => { scale.value=s.scale; angle.value=s.angle; }})}/>
<View use={swipe({direction:'left', onSwipe:s => remove()})}/>
```

`DragState` has clientX/Y, offsetX/Y, startX/Y, dx/dy, deltaX/Y, vx/vy, pointerType and first/last/canceled. `PinchState` has scale, angle, originX/Y, clientX/Y, source (`'touch' | 'trackpad'`) and first/last/canceled. Defaults: long press 500 ms; drag 3 px for mouse and pen callbacks (8 px for touch and MotionValue); swipe 30 px at 0.15 px/ms or more. Single-finger recognizers claim in mount order; `pinch` takes over two-finger touch and desktop trackpad-wheel zoom (a second finger voids single-finger recognition and the first is lifted to avoid jumps). Before claiming, events go to the parent Scroll; after it the recognizer calls preventDefault / stopPropagation and captures the pointer.

## Async display and exit

Await shows pending until the first result. A new Promise keeps the content and sets the pending signal; its result updates the value signal in place, so the subtree keeps its nodes, scroll position and focus. Late results of old requests are dropped. An idle AsyncComputed stays pending. An error shows catch, or goes to the ErrorBoundary without catch.

The Suspense subtree is built off screen, all requests start in parallel, and it is shown once when every Await in it has its first result. An Await with its own pending is not counted. Nested Suspense manage their own Await. ref, autofocus and use run when it is shown.

When control flow removes content, its scope is frozen and its effects and events stop at once; nodes are removed and refs reset after the async cleanups, run in parallel, finish. `exitMode`: sync (default, old and new coexist), wait (the new content is mounted after the old one has left), popLayout (the old element leaves the layout). In Show, For and Presence, content that is shown again while its exit work still runs is brought back with its state. The outermost exit collects nested cleanups. Disposing the whole App removes nodes at once; `await app[Symbol.asyncDispose]()` waits and reports failures.

## Overlays

Under each window root are two containers that cover the window: the hierarchical layer, and `Window.topLayer` above it.

- Without `target`, layers stack by the scope tree. The parent is the nearest outer Portal; a child is above its parent, siblings stack in opening order. Closing a parent closes its children.
- `target={Window.topLayer}`: above the whole hierarchy. A Portal opened inside is still its child.
- Another element as `target`: plain insertion, no stacking. target is read once, at mount.
- `modal` (not with another element): layers below it and the app content cannot be hit or focused and are skipped by screen readers; its children and the layers above stay interactive.
- `portal(fn, opts)` returns a PortalHandle: `dispose()` / `using` removes at once, `await using` runs the exit first. It closes with the current scope; called in an event handler, with the window.
- Context and Theme follow the scope tree; events bubble along the element tree.
- On the Web the two layer roots are `position:fixed` containers at the end of body (z-index 2147483646 and 2147483647). They are removed when the last render ends.

## Components (`@lapisui/primitives`)

Headless components: behavior, keyboard, focus and accessibility attributes only; the look comes from your class / style. Compound parts are static properties (`Dialog.Trigger`). State is controlled or uncontrolled (`open` / `defaultOpen` / `onOpenChange`, `value` / `defaultValue` / `onValueChange`, `checked` / `defaultChecked` / `onCheckedChange`). Styling hooks are `data-state`, `data-side`, `data-align`, `data-disabled`, `data-highlighted`, `data-orientation` and similar. Each part is one real element that takes class / style / use / ref / events (your handler runs first; `preventDefault()` skips the component's own). There is no asChild.

| Component | Parts | Notes |
|---|---|---|
| `Button` | — | A View with role button: a Tab stop that Enter / Space activate. |
| `Dialog` | Trigger, Portal, Backdrop, Popup, Title, Description, Close | Modal by default (modal Portal layer: nothing below can be hit or focused, Tab cycles inside). Opening focuses the first tabbable element (`initialFocus` changes it); closing returns focus. Escape or a press outside closes (preventDefault in `onEscapeKeyDown` / `onPointerDownOutside` keeps it open); aria-modal, aria-labelledby / -describedby follow Title / Description. With `modal={false}` Tab is not trapped. |
| `confirm()` / `alert()` | — | Imperative modal `role="alertdialog"` returning a Promise; focus starts on Cancel (OK for alert), Escape cancels, outside presses do not close; style through `options.classes`. |
| `AlertDialog` | Trigger, Portal, Backdrop, Popup, Title, Description, Cancel, Action | Declarative alert dialog built on Dialog. |
| `Popover` | Trigger, Anchor, Content, Arrow, Close | Non-modal automatic layer anchored to Anchor (else Trigger), with `placement` / `offset` / `padding` / `flip` / `shift` / `fit`; Escape and outside presses close. Arrow goes inside Content and lands on the edge facing the target, aimed at its center, not past the rounded corners, with the same `data-side`; it is absolutely positioned and sized by your style. |
| `Menu` | Trigger, Anchor, Content, Item, CheckboxItem, RadioGroup, RadioItem, ItemIndicator, Separator, Label, Sub, SubTrigger, SubContent | Arrow key roving (wrapping, skipping disabled), Home / End, typeahead (`textValue`, default the strings in children), Enter / Space / click selects and closes (preventDefault in onSelect keeps it open), Tab closes. Submenus open with ArrowRight / Enter (focusing the first item) or hover; ArrowLeft / Escape close only the submenu. |
| `ContextMenu` | Trigger, Content, Item, Separator, Sub, SubTrigger, SubContent | Menu opened at the pointer. `popupMenu(items, at)` opens one imperatively. |
| `tooltip(content, opts)`, `Tooltip` | attachment / component | Shown after `delay` of hover (default 700 ms) or at once on focus; hidden on leave, blur, press or Escape; the trigger has aria-describedby while shown; the tooltip does not take hits. Default placement top. |
| `HoverCard`, `hover()` | — | Content shown on hover intent. |
| `toast()` / `Toaster` | — | Global queue with an API like that of sonner. `toast(msg, {description, duration, action, id, type})` returns a handle (dismiss); `toast.success/.error/.info/.warning/.loading` (loading stays by default); `toast.promise(p, {loading, success, error})` turns the loading toast into success / error under the same id, `unwrap()` gets the original result; `toast.dismiss(id?)`, `toast.list()`. Toaster puts a `role="region"` in `Window.topLayer` showing the newest `max` (default 3), `duration` default 4000 ms; timers pause while the pointer or focus is inside (`data-expanded`; `expand` keeps it on). Each toast has `data-type`, `data-index` (0 = newest) and `data-front`; stacking is your CSS. Errors are `role="alert"`; `swipeDirections` (default `['right']`) swipes away; a press inside does not close menus or popovers. |
| `Checkbox`, `Switch`, `RadioGroup` | Indicator / Thumb / Item, Indicator | Checkbox supports `'indeterminate'` (aria-checked=mixed), Space toggles, Enter does nothing; Switch uses Space / Enter; RadioGroup has one Tab stop (the checked item, else the first enabled one), arrows move and check. |
| `ToggleGroup` | Item | Group of toggle buttons. |
| `Tabs` | List, Trigger, Content | automatic (arrows select) / manual (Enter / Space select), horizontal / vertical, `loop`; `keepMounted` panels stay mounted, hidden with display:none when not selected. |
| `Collapsible`, `Separator` | Trigger, Content | Collapsible has keepMounted too; Separator has `orientation` and `decorative` (role=none). |
| `Select` | Trigger, Value, Content, Item | Trigger is `role="combobox"` (aria-haspopup=listbox, aria-expanded, aria-controls), Content an anchored `role="listbox"`. Opening focuses the selected option (else the first / last); arrows / Home / End rove (skipping disabled), typeahead, Enter / Space / click select and close; Escape / outside / Tab close and focus returns to Trigger. Value shows the selected label or `placeholder`. |
| `Combobox` | Input, Popup, Option | Text input with an anchored list of options. |
| `Accordion` | Item, Trigger, Content | `type="single"` (`collapsible` allows closing again; otherwise the open one is aria-disabled) or `"multiple"`; Trigger has aria-expanded / aria-controls, Content `role="region"` labelled by Trigger; arrows / Home / End move between triggers; `keepMounted`. |
| `Slider` | Track, Range, Thumb | `min` / `max` / `step` (rounded to the decimals of step, so 0.1 does not drift), horizontal / vertical; Thumb is `role="slider"` with aria-valuemin/max/now; arrows one step, PageUp / PageDown ten, Home / End; a press on the root jumps there and drags with pointer capture; `onValueCommit` after a key or drag. |
| `Sheet` | Trigger, Portal, Backdrop, Popup, Title, Description, Close | Dialog state plus `direction`, `snapPoints` (visible fractions, ascending), `activeSnapPoint`, `dismissible`, `closeThreshold` (default 0.25), `onDrag(progress)`. Popup drags along the direction (`data-dragging`), settles on the nearest snap point, and closes when dragged past the last one beyond the threshold or flung (≥ 0.5 px/ms). A press inside a scroll view that is scrolled away from its start does not start a drag. |
| `Field` | Label, Input, Description, Error | Connects a field with its label, description and error; `invalid`, `required`, `disabled`. |
| `Label`, `Form`, `Progress`, `Swipeable`, `ScrollArea` | — | Labels, forms, progress, swipe actions and scroll areas. |

Behaviors are also exported as attachments: `dismiss` (Escape goes to the top layer only; an outside press goes down from the top until the layer containing it or a modal layer), `focusTrap`, `anchor`, `tooltip`, `hover`, `rovingFocus` (`.item` on each item), `typeahead`.

### Anchoring

`anchor(target, options)` keeps an overlay beside its target while it scrolls. Options: `placement` (default `bottom-start`), `offset` (4), `padding` (8), `flip` and `shift` (on), `fit` (off). The target is an element or a `VirtualElement` (a selection or pointer position: `getBoundingClientRect()` plus an optional `contextElement` that it moves with). `data-side` is the actual side, updated on a flip; `onSideChange` is called when it changes.

Natively the compositor places the overlay every frame. The Web uses CSS anchor positioning where it is supported; there it does not shift the overlay and keeps no margin to the window edges. Otherwise, and always for a `VirtualElement`, it computes the position on mount, scroll and window resize.

`fit` (also on Content of Popover, Menu and Select) limits the overlay to the space on its side: height above and below, width left and right. When neither side fits, the larger one is chosen. Menu and Select Content scroll themselves; Popover children scroll in a container inside Content, so put their layout (`flex`, `gap`) on a container of your own. Your `maxHeight` / `maxWidth` still apply. The limit follows open, resize and the soft keyboard at once, but scrolling only after it stops. If the space shrinks meanwhile, a native overlay crosses the window edge, while CSS anchoring keeps it in the window and covers part of the target. A `fit` overlay treats the top edge of the soft keyboard as the window bottom; other overlays ignore the keyboard.

### Carousel and mask

- `@lapisui/primitives/carousel`: `carousel(options, onApi)` is an attachment with the interface of `embla-carousel`, which the Web runs. Native drags and snaps on the compositor. `containScroll` takes false, "trimSnaps" or "keepSnaps".
- `@lapisui/primitives/mask`: `mask({mask, preprocessors, postprocessors})` is an attachment with the interface of `@maskito/core`, which the Web runs. Native applies the mask after each input that is not part of a composition. `mask` is a RegExp or an array with one entry per character.

`@lapisui/kit` has `Carousel` and `MaskedInput` components over them.

## Navigation

- **`Window.navigation`** is a subset of the Navigation API: currentEntry, entries(), canGoBack / canGoForward, navigate(url, {state, history, info}), back / forward / traverseTo, the navigate / currententrychange / navigatesuccess / navigateerror events, and NavigateEvent with navigationType, destination, canIntercept, signal, info and intercept({handler}). The Web uses the browser's; without it entries() throws, there is no fallback to History. Native and testing keep an in-memory history per window; its first URL is the render option `url`, default `/`. There is no precommitHandler, reload or navigation to another document.
- **`NavigationStack.entries<E>({initial, url?})`** returns a read-only reactive list (iterable, length, at) with push, back, replace and reset, linked both ways with the window's history. push adds a history entry; replace and reset replace it. back traverses when the previous history entry belongs to this list, else (after a deep link) it pops one item. Each history entry keeps its array in memory. An entry without one is read with `url.decode`. A window can have one linked list; a second throws. It is released with the scope.
- **`<NavigationStack entries scene by?>{(e) => JSX}</NavigationStack>`** mounts every item of `entries` once, matched by identity or `by(e)`. `content(e)` in the scene returns the same mounted instance each time. Items that the scene does not place leave the screen and keep their state. An item that leaves entries runs its exit. `scene` is reactive: a change moves the instances into the new scene.
- Scenes (also `NavigationStack.Single` and so on): `Single` shows the last item; `Sheet` puts it in a bottom panel over the previous one; `ListDetail` has two columns, on the left the last item that is not a detail, on the right the last item if it is one. `isDetail` defaults to "not the first". Transitions are up to the scene.

```tsx
const stack = NavigationStack.entries<Route>({ initial: [{ kind: 'list' }], url: codec });
<NavigationStack entries={stack} scene={Window.innerWidth >= 840 ? Mail : Single}>{(e) => <Page entry={e} />}</NavigationStack>
```

## Window

`Window.open(view, options?)` opens a window and returns a `Window` instance synchronously (`opened`, `closed`, `url`, `title`, `state`, `active`, `titleBarArea`, `close()`, `setState(state)`, `resize(w, h)`, `activate(after?)`, `onClose(fn)`, `protectFromCapture(on)`, `beginMove()`, `showMenu()`). The first window opened with a `view` while `Window.main` is `null` becomes `Window.main`, and its view is retained for `Window.open(options)` and system-opened UIKit scenes. `Window.current` returns the `Window` of the nearest render root, `Window.all` lists open windows, and `Window.canOpen` reports whether another window can be opened.

`Window` also has static and instance getters: innerWidth, innerHeight, devicePixelRatio, navigation, systemColorScheme, pointer (`{ kind, coarse, hover }`), highContrast, reducedMotion, fontScale, maxFps, safeArea, keyboard, active, state, titleBarArea, root and topLayer. Static getters read `Window.current` (the nearest render root, else the event being dispatched, else they throw). Reads are tracked. `systemColorScheme` is the preference of the system; what the app shows is `Theme.colorScheme`.

- `keyboard.height` is the final amount that the keyboard covers; `durationMs` and `curve` describe its animation.
- The classes `pt-safe`, `pr-safe`, `pb-safe`, `pl-safe`, `px-safe` and `py-safe` pad by the safe area; `-[6px]` adds 6 px. `pb-keyboard` pads by the larger of the bottom safe area and the keyboard, with a new layout.
- `use={avoidKeyboard('dock')}` on a native bottom bar moves it above the keyboard in the compositor; `use={avoidKeyboard('scroll')}` on a Scroll keeps the focused caret visible. Use one of the two in one place. The Web ignores them.

## Long lists

`VirtualList` creates and destroys components by window; children receives `(item: T, index: ReadonlySignal<number>)`. `RecycleList` reuses components in pools by `itemType`; children receives `(item: ReadonlySignal<T>, index: ReadonlySignal<number>)` and must read `item.value` in JSX, effect or computed. Local state in a slot is not reset when its data changes, so keep business state in the data.

```tsx
import { VirtualList, RecycleList, Text, ref } from '@lapisui/core';
import type { VirtualListElement } from '@lapisui/core';

const list = ref<VirtualListElement>();
<VirtualList each={todos} by={todo => todo.id} estimateSize={56}
  style={{height: 400}} overscan={112} ref={list} onEndReached={() => more.run()}>
  {(todo, index) => <Text>{index.value}: {todo.title}</Text>}
</VirtualList>;
list.value?.scrollToKey(42, {align: 'center'});

<RecycleList each={feed} by={post => post.id} estimateSize={80}
  style={{height: 400}} itemType={post => post.kind}>
  {(post, index) => <Text>{index.value}: {post.value.title}</Text>}
</RecycleList>;
```

The list container needs a bounded visible size, such as height above. Exported types: `VirtualListProps<T>`, `RecycleListProps<T>`, `VirtualListElement`, `ListAlign`.

| Common prop | Rule |
| --- | --- |
| `each`, `by?` | A tracked.Array updates from its splice records; a plain read-only array replaced through a getter reconciles by the value of `by`; without it, by item identity. Duplicate keys match in order of appearance; NaN is a stable key. |
| `size` / `estimateSize` | Exactly one. A positive number or `(item, index) => number`; size is the exact main-axis size, estimateSize is corrected by ResizeObserver. |
| `horizontal?` | Vertical by default; true takes width as the main axis. |
| `overscan?` | Main-axis pixels rendered beyond the visible area, default 0. |
| `onStartReached?` / `onEndReached?`, `endThreshold?` | Fire once on entering the start / end threshold and re-arm after leaving. Pixels, default 0; an empty or short list can fire both. |
| `ref?` | The host scroll element; has the ScrollElement methods and read-only scrollTop / scrollLeft, plus scrollToIndex / scrollToKey. |
| `anchor="end"` | Starts at the bottom; within 1 px of the bottom, appends and measurement corrections stay at the bottom; after leaving it, the current content keeps its position. The native host also sets `overflow-anchor: end` so Rust sticks to the bottom in the same layout; the Web turns browser anchoring off and TS does it. |
| `group?` / `header?` / `stickyHeaders?` | Adjacent equal keys form a group; header receives the unknown group key; headers show only with both. A header is estimated at 32 px, then measured. Each header sits in an absolute segment spanning its group (zIndex 1); a sticky header is `position: sticky` (natively computed by the Rust compositor while scrolling, CSS on the Web), pushed out by the next group, or stuck left when horizontal. The segment takes no hits (native pass hit mode, Web `pointer-events: none`). |
| `columns?` | A positive integer or `(width) => number`, default 1; each row is as tall as its tallest item, the cross axis is divided equally, a group header has its own row. Horizontal lists advance by columns; the callback still receives the container width. |
| `lanes?` | Masonry: a positive integer or `(width) => number`. Each item goes to the shortest lane (leftmost on ties); group headers span all lanes and start after the tallest. Exclusive with `columns` (both throw TypeError). |
| `id?` / `class?` / `style?` | Apply to the scroll container; getter bindings work. |
| `empty?` | Shown while there are no items. |

`RecycleList` also has `itemType?: (item) => unknown`; without it there is one pool. `scrollToIndex(i, {align?})` / `scrollToKey(key, {align?})` take start (default), center, end or nearest; they align whole grid rows within the scroll range and ignore invalid indexes or missing keys.

When content above is inserted, removed or resized, the first visible row and its pixel offset are kept; if that row is removed, a surviving row after it is preferred, then one before. A focused row stays mounted when it scrolls out or its item changes. A focused row that is removed gives the keyboard focus to the row now in its place, else to the list. VirtualList rebuilds a row when another object takes the same key; RecycleList gives it the new item if the type is the same.

VirtualList rows that scroll out are cleaned up at once, without `exit()` animations; only removed items run them. RecycleList plays no exit; slots out of use keep their scope and bindings and get a new item and index when they are used again.

## Testing

`renderTest(fn, {window?, url?, theme?, sizes?, motion?, log?, strictClasses?, accessibility?})` mounts on an in-memory host.

- `window` and `t.setWindow({…})` set window data; the default is 1024 × 768, scale 1, light, active.
- `sizes` gives `{width, height}` by element id, else by lowercase kind; `t.setSize(element, w, h)` and `t.flushResize()` change them. Give the container and rows of a list sizes this way. A size of 0 keeps the estimate.
- `motion`: `'instant'` (default) finishes animations and exits synchronously; with `'clock'`, `t.advance(ms)` moves a virtual clock.
- `t.settle()` waits for Await, delayed mounts and running exits, and reports cleanup failures. It does not resolve Promises that the test holds.
- `t.getByRole`, `getByText`, `getByLabelText` and their `query*`, `find*` and `getAll*` forms search the accessibility tree; `t.find(kind, { text, id, label })` searches the elements.
- A node has text, element, a11y, click, type, key, focus, blur, scroll, pointer, wheel, select and `ime()` (`box.ime().compose('n').commit('x')`).
- `t.log()` lists the host operations; `log: false` keeps none.
