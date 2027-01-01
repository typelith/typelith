# Styling Lapis UI

This document covers the class compiler, theme files, `Theme`, variants and the styled component package `@lapisui/kit`. It is for application writers and for contributors to the style system.

## Classes

`class` takes a subset of Tailwind class names. The compiler (`packages/lapis-compiler/src/style.ts`) parses each literal at build time and interns it. There is no CSS engine at run time on native targets; the Web gets atomic CSS.

```ts
type ClassValue = string | false | null | undefined | readonly ClassValue[];
```

There is no object form (`{ "p-2": cond }`). Use arrays and conditions.

| Situation | Result |
| --- | --- |
| Unknown class in a checked literal | Build error naming the class |
| Two classes in one literal set the same property (`p-2 p-4`) | Build error |
| Two sources set the same (property, variant) | The later source wins, on both targets |
| `px-4` after `pl-2` from another source | Only the overlapping side is replaced |
| `hover:bg-x` against `bg-y` | No conflict: different variants |

A component that accepts `class` should put the caller's value last:

```tsx
<View class={["px-2 border", props.class]} />
```

### Which strings are checked

The compiler checks literals in `class=`, `styleOf()`, `cls(…)` and in constants annotated `ClassValue`. A plain unannotated string and a string built at run time are not checked. A run-time class that is not in the generated table warns once and is ignored in a development build, and throws in a release build.

### Variants

| Kind | Prefixes |
| --- | --- |
| Interaction | `hover`, `focus`, `focus-visible`, `focus-within`, `active`, `enabled`, `disabled`, `checked` |
| Structure | `first`, `last`, `only`, `odd`, `even`, `empty` |
| Related nodes | `group-*`, `peer-*` |
| Attributes | `aria-*`, `data-*`, `data-[state=…]` |
| Environment | `dark`, `window-inactive`, `motion-safe`, `motion-reduce` |
| Size | `sm`, `md`, `lg`, `xl`, `2xl`, `max-*`, container queries |

Variant order follows Tailwind v3. A program may use at most 20 distinct `aria-*` / `data-*` variants, 24 `group-*` / `peer-*` predicates and 32 group or peer names.

`touch-target` lets a finger hit an element within a square of the theme's `spacing.hit-min`. Layout, painting and mouse hits do not change.

Arbitrary values such as `[13px]` and `[#123456]` work. CSS variable references are not supported; use a theme token.

### Web-only and native-only classes

A few classes have a CSS form but no native drawing. A native build that sees one reports `class '…' (property) is Web-only: reason`. It is never ignored silently.

| Web only | Reason |
| --- | --- |
| `text-justify` | No justification in the native text layout |
| `whitespace-break-spaces` | No native form; `normal`, `nowrap`, `pre`, `pre-wrap`, `pre-line` work everywhere |
| `font-serif` | No serif font in the native renderer |
| `inline`, `inline-block`, `inline-flex` | No inline formatting in native layout |
| `sr-only`, `not-sr-only` | Use accessibility props |
| `resize*` | No resize handles |
| `touch-*` (touch-action) | No native form |

The reverse also exists: theme animations and motion classes are native-only, and Web CSS extraction fails on them with the class position.

Only the native renderer supports a text grid. With `cells-1` each character takes one cell, and with `cells-2` it takes two. Each cell is as wide as the current font's `0`, even when another font supplies the character, so columns stay aligned in terminals, code and tables that mix scripts.

Text direction is left to right only. `text-start` and `text-end` mean left and right.

## Theme files

A theme file is `lith.theme.ts`. It exports a plain object made only of literals: objects, arrays, strings and numbers. The compiler reads it without running it.

| Key | Contents |
| --- | --- |
| `extends` | Array of package presets, such as `@lapisui/kit/theme` |
| `colors` | `#rgb` to `#rrggbbaa`, `rgb()`, `hsl()`; `{ light, dark }` for semantic colors |
| `spacing`, `radius` | Numbers (px) or `"Npx"`, `"Nrem"`, `"Ndpx"`; `rem` is 16 px |
| `fontSize` | Size or `[size, lineHeight]` |
| `fontFamily`, `fonts` | Font stacks and bundled fonts |
| `springs`, `keyframes`, `animation` | Motion tokens |
| `screens`, `containers` | Breakpoints |

An unknown key is an error. `keyframes` cannot animate colors.

A token can take a value per platform: `ios`, `android`, `macos`, `windows`, `linux`, `web`, `web-coarse` (a browser with a coarse pointer), `default`. `web-coarse` applies only to `spacing` and `fontSize`.

```ts
export default {
  extends: ["@lapisui/kit/theme"],
  colors: { primary: { light: "#135793", dark: "#90cdfc" } },
  spacing: { "control-md": { ios: 44, macos: 28, default: 32 } },
};
```

Lookup order (`resolveThemeFile`):

1. An explicit option (the Vite plugin's `theme`, or the macro option `options.theme`). `false` disables the theme. A missing file is an error.
2. `"lith": { "theme": "./kit/lith.theme.ts" }` in the nearest `package.json` above the entry.
3. A `lith.theme.ts` found by walking up from the entry to the directory of the nearest `package.json`.

### Semantic colors

Components use semantic color names, not raw values: `bg`, `surface`, `card`, `popover`, `overlay`, `muted`, `fg`, `primary`, `secondary`, `accent`, `destructive`, `border`, `input`, `ring`, `caret`, `selection` and their `-fg` pairs, plus states such as `success`, `warning`, `info`, `disabled` and `selected`. The list is in `packages/lapis/src/styling/palette.ts`. The declaration order is the native palette slot order, so new names are appended only.

The `focusRing` color styles the default outline that native hosts draw for keyboard focus. It falls back to `ring`. `outline-none` removes the outline.

## Theme at run time

```tsx
<Theme.Provider value={{ colors: { primary: "#d02f2f" } }}>…</Theme.Provider>
```

- `Theme.Provider` overrides `colors`, `spacing`, `radius`, `fontSize` and `shadow` for its subtree, including portals. Inner overrides win.
- Color scheme is application wide. `Theme.setColorScheme("light" | "dark" | "system")` sets it; the default is `system`. A `colorScheme` key inside a provider value is an error at build time and at mount.
- `Theme.value`, `Theme.colorScheme`, `Theme.color`, `spacing`, `radius`, `fontSize` and `screen` are tracked reads. `Theme.screen` notifies only when a breakpoint is crossed.
- A plain object passed to the provider is a snapshot. Mutating it does nothing; change a signal instead.

`style` is a camelCase object. Lengths are pixels and unitless properties stay numbers. Only the generated style fields are accepted (`crates/lapis/style-fields.json`). An object literal is split into one reactive read per property.

## Variants

`variants()` from `@lapisui/core` builds a function from props to a class value.

```ts
const button = variants({
  name: "Button",
  base: "flex items-center rounded-lg",
  variants: { size: { sm: "h-8 px-3", md: "h-10 px-4" } },
  defaultVariants: { size: "md" },
  compoundVariants: [{ when: { size: "sm" }, class: "text-xs" }],
});
button({ size: "sm", class: "mt-2" });
```

With `slots`, the function returns one class value per slot. `extends` names a recipe to build on. Order of application: base and slots, then each variant axis, then compound variants, then override layers (outer first), then the caller's `classes[slot]` and `class`. An invalid variant choice throws. An override with an unknown name throws in a development build and is ignored in a release build.

## `@lapisui/kit`

Styled components over `@lapisui/primitives`: buttons, inputs, switches, checkboxes, sliders, dialogs, toasts, display parts and tabs, plus optional `carousel`, `mask` and `qr` entries. Use one copy of `@lapisui/core` for the application and its components.

```ts
// lith.theme.ts of the application
export default { extends: ["@lapisui/kit/theme"] };
```

Without the preset the build stops and names the missing size. The preset defines control, row, inset and spacing sizes per platform, control and heading font sizes, radius roles and springs.

```tsx
import { Button, Dialog, confirm } from "@lapisui/kit";
<Button variant="outline" onClick={() => void confirm("Publish?")}>Review</Button>
```

To restyle by recipe name, for an app or a subtree:

```tsx
import { UI, defineOverrides } from "@lapisui/kit";
import { cls } from "@lapisui/core";

<UI.Overrides value={defineOverrides({ Button: { base: cls("h-12") } })}>…</UI.Overrides>
```

Layers apply after the recipe and before `classes` and `class`. Nested providers win over outer ones. Write override classes with `cls()` so that the build checks them. Recipe names are `Button`, `Input`, `Switch`, `Checkbox`, `Slider`, `Dialog`, `Toast` and `Parts`; the other parts share the single `Parts` recipe with one slot each.

Recipes are JSON literals in `packages/lapis-kit/src/recipes.ts`, so the manifest builder never runs package code. After editing them run `node build.mjs --generate` in `packages/lapis-kit` to refresh `recipes.json`.

## Testing styles

`renderTest(fn, { strictClasses: true })` throws when a class is not in the registered table. The table must be registered first, by importing the compiler's collection module or calling `registerWebClasses`.
