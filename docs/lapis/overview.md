# Lapis UI overview

Lapis UI is the fine-grained reactive UI library of Typelith. This document is for application writers: components, signals, styling and how a project is set up. Internals are in [architecture.md](architecture.md).

## Model

- A component is a plain function. It runs once, when it mounts.
- State lives in signals. A read inside an effect, a computed value or dynamic JSX creates a dependency. A read in the component body is a snapshot.
- `@lapisui/compiler` turns dynamic JSX expressions into property getters and separate bindings. It runs for the native target and for the Web. Setting `jsxImportSource` alone does not set up tracking.
- The same source has two hosts: the DOM on the Web, and the Rust engine (module `lith:native:lapis`) on native targets. The host is picked by package conditions; see [platforms](../platforms/overview.md).

## Packages

| Package | Contents |
| --- | --- |
| `@lapisui/core` | Elements, control flow, navigation, context, theme, `Window`, gestures, lists, `render`; subpaths `signals`, `motion`, `testing`, `web` |
| `@lapisui/compiler` | The compile-time transform: a native macro and a Vite plugin |
| `@lapisui/primitives` | Headless components: behaviour, keyboard, focus, accessibility |
| `@lapisui/kit` | Styled components, recipes and a theme preset ([styling.md](styling.md)) |
| `@lapisui/editor` | Block editor ([text-and-editing.md](text-and-editing.md)) |

Capabilities such as camera or clipboard are separate packages ([platforms](../platforms/overview.md)).

## Project setup

[Getting started](../getting-started.md) walks through a first app. A Lapis project needs:

```json
{
  "dependencies": { "@lapisui/core": "...", "@lapisui/primitives": "..." },
  "lith": { "macros": { "@lapisui/compiler": {} } }
}
```

```json
{ "compilerOptions": { "jsx": "preserve", "jsxImportSource": "@lapisui/core", "customConditions": ["typelith"] } }
```

On the Web, use the Vite plugin from `@lapisui/compiler/vite` and import `virtual:lapisui/styles`.

```tsx
import { Text, View, Window } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { Button } from "@lapisui/primitives";

function Counter() {
  const count = signal(0);
  return (
    <View class="flex flex-col gap-2 p-4">
      <Text>{count.value}</Text>
      <Button onClick={() => count.value++}>Add</Button>
    </View>
  );
}

const win = Window.open(() => <Counter />, { width: 640, height: 480 });
await win.closed;
```

`Window.open` opens the application window on native targets (default size 800 by 600) and mounts into a root element in `document.body` on the Web. `render(fn, element)` mounts a view into an existing DOM or native host element. There is no built-in `Button`; use the one from `@lapisui/primitives`.

## Signals

`@lapisui/core/signals` has no run-time dependency and uses no proxy. `@lapisui/core` does not re-export it.

| API | Behaviour |
| --- | --- |
| `signal(value, { equals }?)` | Read and write `.value`; `peek()` reads without tracking. Change is judged with `!==` by default |
| `computed(fn)` | Lazy and cached; `computed.async` gives cancellation and drops stale results |
| `effect(fn)` | Runs at once, then when a dependency changes. A returned function is ignored; register cleanup with `defer` |
| `scope({ onError }?)`, `defer` | Ownership. Cleanups run in reverse order; async cleanup is allowed in a scope, not in an effect |
| `batch`, `untracked`, `action` | Grouping, untracked reads, submissions with a concurrency policy |
| `tracked`, `cached`, `batched` | Decorators; `tracked.Array`, `tracked.Map`, `tracked.Set` collections |

```ts
using owner = scope();
owner.run(() => {
  const n = signal(1);
  effect(() => {
    console.log(n.value);
    defer(() => console.log("cleanup"));
  });
});
```

Dependencies are collected only from the synchronous part of a function; nothing is tracked after `await`. Collections are shallow: give element fields their own signal or `@tracked accessor`. The full API is in [`packages/lapis/SIGNALS.md`](../../packages/lapis/SIGNALS.md).

## Components and JSX

Built-in elements are `View`, `Text`, `Image`, `Icon`, `Input`, `TextArea`, `Scroll`, `Link` and `Path`. They are real functions; the compiler recognises named imports from `@lapisui/core` (and aliases of them). A re-export or a local component with the same name is an ordinary function. Lowercase HTML tags are an error in shared code; a Web-only file may import `@lapisui/core/web` to use them.

Rules the compiler relies on:

- Destructuring a component's first parameter, or `const { a, ...rest } = props` as the first statement, keeps reactivity. Computed keys, nested patterns and reassigned bindings are read once, as in JavaScript.
- Do not copy a reactive field into a local outside an effect: `const { title } = todo` stores the value of that moment.
- A getter body cannot use `this`, `arguments` or `super`; store them in a local first.
- A signal object is not a valid child. Write `{count.value}`.

Common props are `class`, `style`, `ref`, `use`, `id`, `role`, `tabIndex`, `aria-label`, `aria-hidden` and `children`, plus pointer, key, focus and wheel events. Other `aria-*` values are set with `use={a11y({ … })}`. `on*` props are not reactive. Each handler runs in its own batch.

`ref<T>()` returns a signal that is set after insertion and cleared after removal. `onMount(fn)` runs once, after nodes, refs and `use` attachments are in place.

### Attachments

`use={a}` or `use={[a, b]}` takes functions `(element) => void`. Each runs in its own child scope and cleans up with `defer`.

| Attachment | Purpose |
| --- | --- |
| `drag`, `swipe`, `pinch`, `press` | Gestures. Long press is 500 ms; a swipe needs 30 px at 0.15 px/ms |
| `a11y`, `contextMenu`, `focusWithin`, `avoidKeyboard`, `back` | Accessibility, context menus, focus, soft keyboard, back navigation |
| `exit(fn)` | Exit work; `fn` may return a promise |

### Control flow

| Component | Behaviour |
| --- | --- |
| `Show`, `Switch`, `Match`, `Else` | `Else` is the last child of `Show` or `Switch`. The callback receives a signal. `keyed` remounts when the value changes |
| `For` | `each` accepts an array or a tracked array. Rows are matched by identity and the callback gets the item. With `by={x => x.id}` rows are matched by key and the callback gets a signal of the item. `where` filters |
| `Await`, `Suspense` | Show promises or async computed values. `Suspense` covers the first display of a subtree |
| `ErrorBoundary` | `fallback(error, reset)` for errors in mount and effects |
| `Presence`, `Portal`, `portal()` | Keep a child while it leaves; layered overlays |
| `VirtualList`, `RecycleList` | Long lists. Only visible rows exist. `by` names the row identity, `empty` the placeholder |

`exitMode` on control flow is `sync` (default), `wait` or `popLayout`. Disposing the whole app removes the tree at once, with no exit animation; `await using` also waits for async cleanup.

```tsx
<For each={todos} by={(t) => t.id}>{(todo) => <Text>{todo.value.title}</Text>}</For>
```

## Overlays, navigation and headless components

`Portal` stacks layers by scope nesting. `target={Window.topLayer}` is above the whole hierarchy. `modal` blocks everything below from hits, focus and screen readers. Put menus, popovers and dialogs in a portal; a `fixed` box alone paints in tree order.

`NavigationStack` renders a list of entries with a scene: `Single`, `Sheet` or `ListDetail`. `NavigationStack.entries({ initial, url })` links the list to the window history (`window.navigation`, a subset of the Navigation API; native hosts keep an in-memory history per window). One window can link one list.

`@lapisui/primitives` provides button, dialog, alert dialog, sheet, popover, hover card, menu, context menu, tooltip, toast, select, combobox, tabs, accordion, collapsible, checkbox, switch, radio group, toggle group, slider, progress, scroll area, field, label, form, swipeable, separator, carousel and input mask. Compound parts are static properties (`Dialog.Trigger`). State is controlled or uncontrolled (`value` / `defaultValue` / `onValueChange`). Parts expose `data-*` attributes for styling.

## Window and environment

`Window` is both the window instance returned by `Window.open` and a static accessor for the nearest render root (`Window.current`, `Window.main`, `Window.all`, `Window.canOpen`). Instance and static getters include `innerWidth`, `innerHeight`, `devicePixelRatio`, `safeArea`, `keyboard`, `pointer`, `navigation`, `reducedMotion`, `fontScale`, `active`, `state` and `titleBarArea`. Reads are tracked. Instances also have `title`, `url`, `opened`, `closed`, `setState`, `resize`, `activate`, `onClose`, `close`, `protectFromCapture`, `beginMove` and `showMenu`.

On desktop platforms (Wayland, X11, Windows and macOS), pass `{ customTitleBar: true }` to `Window.open(view, options)` so the application draws its own title bar from the first frame. The content then reaches the top edge, and the window edges still resize it. On macOS the three system window buttons remain in the top-left corner and `win.titleBarArea` (`{ left, right, height }`) reports their width (`0` in full screen). On Web, Android and iOS, and on Wayland without subsurfaces or the viewporter, `win.opened` rejects with `UNSUPPORTED_OS`.

Draw the title and, where `win.titleBarArea.left === 0`, the window buttons yourself. Connect the buttons to `setState("minimized")`, `setState(win.state === "maximized" ? "normal" : "maximized")` and `close()` on the window. Call `beginMove()` while the primary pointer is down on the title bar; a double-click performs the desktop's title-bar action. Call `showMenu()` on a secondary click where the desktop provides a window menu (Wayland, X11 with `_GTK_SHOW_WINDOW_MENU` and Windows).

`refresh()` rebuilds every mounted root; `app.refresh()` rebuilds one. State outside the tree (modules, history) survives. Use it for rare, explicit switches such as the display language.

Import `requestAnimationFrame` and `cancelAnimationFrame` from `@lapisui/core` to schedule work before drawing. `requestAnimationFrame(callback)` calls the callback once with the next frame’s time in milliseconds and returns a handle you can pass to `cancelAnimationFrame(handle)`. The Web uses the browser’s frame functions, native apps use the Lapis frame clock, and Node uses a 16 ms timer with `performance.now()`.

## Assets

An imported asset is a URI string. The same source works on the Web and natively, where a release build carries the asset inside the executable.

## Styling

`class` takes a Tailwind subset that the compiler checks and compiles. Conflicts inside one literal are a build error. Across sources, the later one wins. Object syntax is not supported.

```tsx
<View class={["px-4 py-2", active.value && "bg-primary", props.class]} />
```

`style` is a camelCase object; lengths are pixels. A theme file `lith.theme.ts` defines tokens, `Theme.Provider` overrides them for a subtree, and `Theme.setColorScheme` sets light or dark for the whole app. See [styling.md](styling.md).

## Testing

`@lapisui/core/testing` has two hosts. `renderTest` uses an in-memory host with queries (`getByRole` and friends), input simulation and a virtual clock. `renderNativeTest` uses the real layout and compositor without a window.

```tsx
import { ref } from "@lapisui/core";
import { Button } from "@lapisui/primitives";
import { renderNativeTest } from "@lapisui/core/testing";

const button = ref();
using app = renderNativeTest(() => <Button ref={button}>OK</Button>);
app.frame();
const box = app.bounds(button.value!);
app.click(box.x + box.width / 2, box.y + box.height / 2);
app.capture("clicked.png");
```

For pixel-exact results use the reference renderer (`LITH_UI_RENDERER=reference`); see [architecture.md](architecture.md#renderers).

## Limits

- Right-to-left text is not displayed correctly on native targets ([text-and-editing.md](text-and-editing.md)).
- There is no built-in line break element. Use `"\n"` in a `whitespace-pre-line` paragraph.
- Some classes work only on the Web and are a build error on native targets ([styling.md](styling.md)).
