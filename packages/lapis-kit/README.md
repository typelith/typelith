# @lapisui/kit

Styled components over `@lapisui/primitives`. The theme preset, recipes and `UI.Overrides` are described in
[styling](../../docs/lapis/styling.md), the behavior of the parts in the
[@lapisui/core reference](../lapis/README.md#components-lapisuiprimitives).

The application extends the preset `@lapisui/kit/theme` in its `lith.theme.ts`. An app inside a repository, without
node_modules, names the package by directory in package.json (`"@lapisui/kit": "file:../../packages/lapis-kit"`).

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
for `MaskedInput`. See [the native gallery](test/native/main.ts) for examples.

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

Build lapis-compiler, lapis and lapis-primitives first. Run `pnpm build` here to
check the manifest and emit the precompiled Web recipes. After editing the JSON
literals in src/recipes.ts, run `node build.mjs --generate` to refresh recipes.json.
`pnpm test` runs the tests. `pnpm golden` compares pictures and accessibility trees of the native gallery; it needs the
Lapis archive and the toolchain. `pnpm golden:record Form States` records those samples again, without names all of them.
