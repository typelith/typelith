# @lapisui/kit

Styled components of Lapis UI, and the theme they follow.

## Install

```sh
npm install @lapisui/kit@latest @lapisui/primitives@latest @lapisui/core@latest @lapisui/compiler@latest
```

`lith`, the Typelith toolchain, compiles it: [Getting started](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#installation) says how to install it.

## Example

```ts
// lith.theme.ts
export default { extends: ["@lapisui/kit/theme"] };
```

```tsx
// src/main.tsx
import { Window } from "@lapisui/core";
import { Button } from "@lapisui/kit";

const win = Window.open(() => <Button onClick={() => console.log("pressed")}>Hello</Button>, { width: 480, height: 320 });
await win.closed;
```

## Platforms

Built from npm on Linux and macOS, and for the Web with Vite. Android and iOS apps are not tested from npm. Windows: not supported yet, planned.

## Components

Styled components over `@lapisui/primitives`. The theme preset, recipes and `UI.Overrides` are described in
[styling](https://github.com/typelith/typelith/blob/main/docs/lapis/styling.md), the behavior of the parts in the
[@lapisui/core reference](https://github.com/typelith/typelith/blob/main/packages/lapis/README.md#components-lapisuiprimitives).

The application extends the preset `@lapisui/kit/theme` in its `lith.theme.ts`. 
```tsx
import { Button, Switch, Dialog, confirm } from '@lapisui/kit';

const notifications = <Switch aria-label="Notifications" defaultChecked />;
const ask = <Button variant="outline" onClick={() => void confirm('Publish?')}>Review</Button>;
const settings = <Dialog>
  <Dialog.Trigger>Settings</Dialog.Trigger>
  <Dialog.Portal>
    <Dialog.Backdrop />
    <Dialog.Popup>
      <Dialog.Title>Settings</Dialog.Title>
      {notifications}
      <Dialog.Close>Done</Dialog.Close>
    </Dialog.Popup>
  </Dialog.Portal>
</Dialog>;
```

Compound components follow the public primitive parts. Checkbox, Switch and Slider
provide default children. Use `classes` for their slots or supply custom children.
An explicit part takes its own `class`. Per-call dialog classes extend the standard skin.
The small controls have `touch-target`. A dialog scrolls when it is too long for the window; put the
long part in a `<ScrollArea>` to keep the buttons below it in view. A radio item draws its circle and the values of
a Select or Combobox their tick; the items of a menu show theirs with `<Menu.ItemIndicator />`.
Use `@lapisui/kit/carousel` for `Carousel` and `Carousel.Slide`, and `@lapisui/kit/mask`
for `MaskedInput`. See [the native gallery](https://github.com/typelith/typelith/blob/main/packages/lapis-kit/test/native/main.ts) for examples.

### QR codes

```tsx
import { QrCode, qrCode } from '@lapisui/kit/qr';

const ticket = <QrCode text="01234567" class="w-48 h-48" aria-label="Entry ticket" />;
const code = qrCode('01234567', { errorCorrection: 'Q' });
```

Set both dimensions with `class`. The image centers whole device pixels per module when
they fit and keeps a white margin of at least four modules even in dark mode. Without
a class it uses four layout units per module. For custom drawing, `code.size` excludes
the margin and `code.dark(x, y)` starts at the top left, returning false outside.
Both APIs accept `errorCorrection` (L, M, Q or H, default M). They use the smallest
Model 2 version (1–40) for a single numeric, alphanumeric or UTF-8 byte segment
without ECI. On overflow, `RangeError` reports the byte-mode limit for the level.

