# @typelith/i18n

Messages in ICU syntax with `.po` catalogs, compiled into the program.

## Install

```sh
npm install @typelith/i18n@latest
```

`lith`, the Typelith toolchain, compiles it: [Getting started](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#installation) says how to install it. For the Web, install `vite` and add the plugin `@typelith/i18n/vite`.

## Example

```jsonc
// package.json
{ "lith": { "locales": ["en", "de"], "i18n": { "catalogs": "locales/{locale}.po" } } }
```

```po
# locales/en.po
msgid ""
msgstr ""
"Language: en\n"
```

```po
# locales/de.po
msgid ""
msgstr ""
"Language: de\n"

msgid "Hello {name}"
msgstr "Hallo {name}"
```

```ts
// src/main.ts
import { i18n } from "@typelith/i18n";
import { t } from "@typelith/i18n/macro";

const greet = (name: string): string => t`Hello ${name}`;
console.log(greet("Ada"));
await i18n.setLocale("de");
console.log(greet("Ada"));
```

It prints `Hello Ada` and `Hallo Ada`.

## Platforms

Native programs are built and run from npm on Linux and macOS, and a Vite build takes the package. Android, iOS and Windows are not tested from npm.

## How it works

- **The locale belongs to a session.** `t` and the exported `translate` use the default session `i18n`. Several windows or requests can each create `new I18n()` and translate the same descriptor with `session.translate(descriptor)`. Read-only message tables load on first use of a locale and are shared by sessions.
- **UI hookup on demand.** After importing `@typelith/i18n/lapis`, the locale of the default session is given to Lapis when the catalog is ready; a switch updates the locale first and then calls `refresh()`. Independent sessions can set their own refresh callback.
- **Compile time.** The macro sees every `t` in the program and the `.po` of each locale: each message is compiled per locale into one TS formatting function, and a call site keeps only a dense integer id
  (`__i18n.message(__i18nc.M_…, [\`${name}\`], [count])`). A missing translation, mismatched placeholders, incomplete plural categories and ICU syntax errors are reported at the source location at build time.
- A `.po` msgid is the ICU sentence in the source language.
- Numbers, dates and plural categories go through standard `Intl.NumberFormat` / `DateTimeFormat` / `PluralRules`: the same code on Node, browsers and native (ICU4X, covering
  every locale in `lith.locales`), with no per-platform rule tables.

## Configuration

The project lists `@typelith/i18n` in dependencies. Native builds, Vite and `lith-i18n` read the same section of package.json:

```jsonc
// package.json
"lith": {
  "locales": ["en", "zh-Hans"],          // the only list of locales (it also trims the ICU4X data); this order is i18n.locales
  "sourceLocale": "en",                   // the language written in the source (default locales[0])
  "i18n": { "catalogs": "src/{dir}/locales/{locale}.po", "missing": "error" }
}
```

- `catalogs` (relative to package.json): `{locale}` is the locale; `{dir}` is the path of the source file's directory relative to the part of the pattern before `{dir}`
  (`src/a/b/x.tsx` → `src/a/b/locales/zh-Hans.po`). Without `{dir}` there is one catalog for the whole package. Messages are distinguished by (directory, context, msgid).
- `missing`: what to do for a missing translation: `"error"` (build fails), `"warn"` (default; warn and use the source language), `"source"` (use the source language silently). An entry marked `#, fuzzy` counts as missing.
- Vite and `lith-i18n` take `locales/{locale}.po` when `catalogs` is not set. A native build then reads no catalog, so set it.

### Vite (Web)

```ts
// vite.config.ts
import i18n from '@typelith/i18n/vite';
import lapis from '@lapisui/compiler/vite';
export default { plugins: [i18n(), lapis()] };   // i18n first: the JSX rewritten from <Trans> then goes to the Lapis macro
```

- Configuration as above: the package.json nearest to the Vite root that has `lith.locales` (or `i18n({ config: 'path/to/package.json' })`).
- The message catalog is the virtual module `virtual:lith/i18n` (the same generated code as the collection module); the macro imports it automatically into each file that uses `@typelith/i18n`.
- Dense ids depend on the messages of the whole program: development and build start by scanning the ts/tsx files under `include` (default: root) that mention `@typelith/i18n`; ids are sorted by file path,
  independent of transform order. A `.po` is a dependency: when it changes, the files that use it are checked again and the page reloads. During a build, a file outside the scan that changes the catalog is an error (add its directory to `include`).
- Macro errors are Vite build errors (with source location); warnings such as I18N002 are Vite warnings.

## Syntax (`@typelith/i18n/macro`, exists only at compile time)

```tsx
import { t, msg, plural, select, selectOrdinal, num, date, Trans } from '@typelith/i18n/macro';
import { i18n, translate } from '@typelith/i18n';

const TITLE = msg`Inbox`;                                   // at module top level only msg works (translated later)
function Inbox(props: { name: string; unread: number }) {
  return <View>
    <Text>{translate(TITLE)}</Text>
    <Text>{t`Hello ${props.name}`}</Text>                   // msgid "Hello {name}"
    <Text>{t`You have ${plural(props.unread, { 0: 'no messages', one: '# message', other: '# messages' })}`}</Text>
    <Text>{t({ message: 'Open', context: 'verb', comment: 'Button that opens a file' })}</Text>
    <View class="flex flex-row"><Trans>Read <Text class="font-bold">the docs</Text> first</Trans></View>   // msgid "Read <0>the docs</0> first"
  </View>;
}
await i18n.setLocale(i18n.negotiate(navigator.languages));
```

| Syntax | ICU (msgid) |
|---|---|
| `t\`Hello ${name}\`` | `Hello {name}`: identifiers and members `a.b.name` are named `{name}` (the same source text is the same value); other expressions are `{0}`, `{1}` in order |
| `plural(n, { 0: '…', one: '# …', other: '…' })` | `{n, plural, =0 {…} one {# …} other {…}}`: `#` in a branch is the number formatted for the current locale; a branch may be a template with `${…}` |
| `selectOrdinal(n, { one: '#st', two: '#nd', few: '#rd', other: '#th' })` | `{n, selectordinal, …}` |
| `select(v, { admin: '…', other: '…' })` | `{v, select, admin {…} other {…}}` (other is required) |
| `num(x, 'percent' \| 'integer' \| 'compact')`, `date(d, 'short' \| 'medium' \| 'long' \| 'full')` | `{x, number, percent}`, `{d, date, short}` |
| `t({ message: 'Hi {name}', values: { name } })` | the ICU string is the msgid as is; values are given by name |
| `msg\`…\``, `msg({ message: 'Hi {name}' })` | returns a `MessageDescriptor`; placeholders of an ICU string without a value are left to `translate(d, { name })` |
| `t(descriptor)` (the descriptor is a variable) | `translate(descriptor)` at run time |
| `<Trans>Read <X>the docs</X>, {name}</Trans>` | `Read <0>the docs</0>, {name}`: rich text, see below |

plural / select / … used on their own (not inside `t\`…\``) form a message of their own. Placeholders are evaluated in source order (as in the same template literal; `t({ message, values })` uses the written order of values), so side effects keep their order.

## Rich text: `<Trans>`

Use `<Trans>` when a sentence contains elements (links, bold text, buttons): the whole sentence is one message, elements are numbered as tags in order of appearance, and translators may move the tags.

```tsx
import { Trans, plural } from '@typelith/i18n/macro';

function Notice(props: { name: string; count: number }) {
  return <View class="flex flex-row gap-1">
    <Trans comment="Home page hint">
      Hi {props.name}, read <Text class="font-bold">the docs</Text> or <Button onClick={help}>ask</Button>
      ({plural(props.count, { one: '# new reply', other: '# new replies' })})<Icon name="bell"/>
    </Trans>
  </View>;
}
```

```po
#. Home page hint
msgid "Hi {name}, read <0>the docs</0> or <1>ask</1>({count, plural, one {# new reply} other {# new replies}})<2/>"
msgstr "Hallo {name}, <1>fragen</1> oder <0>die Dokumentation</0> lesen ({count, plural, one {# neue Antwort} other {# neue Antworten}})<2/>"
```

- The result is Lapis children (`Child`: an array of strings and elements), usable as a JSX child or returned as an expression; a `<Trans>` without tags yields a string.
- Text follows the JSX rules (as in Lapis: leading and trailing space of each line removed, empty lines removed, one space between lines); `{"…"}` is literal text, `{expr}` is a placeholder (named as in `t`),
  and `{plural(…)}` / `{select(…)}` / `{num(…)}` / `{date(…)}` are ICU arguments. `<>…</>` is transparent (its content joins the parent).
- Elements: `<X …>content</X>` is `<n>content</n>`, `<X …/>` is `<n/>`. The element and its attributes stay at the call site; the content is replaced by the part inside the tag in the translation.
  Elements (including attribute expressions) are evaluated after the text is built, in translation order; placeholders are still evaluated first, in source order.
- The only attributes are `context` and `comment` (string literals, as in `t({ … })`). `<Trans>` cannot be nested and cannot be at module top level (I18N006).
- Tags in the translation must correspond one to one to the source message (they may move; none may be added, dropped or duplicated, each plural and select branch counted separately, and `<0/>` and `<0>…</0>` are not interchangeable), else I18N003.
- The characters U+FDD0–U+FDD2 in a text value become U+FFFD: they mark the tags inside a message. The result is a list of siblings: put it in an inline container such as `View class="flex flex-row"`; keep using `t` for plain text paragraphs.

## Runtime API (`@typelith/i18n`)

- `i18n.locale` / `i18n.locales` / `i18n.sourceLocale`: plain reads.
- `i18n.setLocale(l): Promise<void>`: throws `RangeError` if `l` is not in `lith.locales`; does nothing if it is current; otherwise loads the catalog and calls this session's `onLocaleChange`.
- `i18n.negotiate(preferred: readonly string[]): string`: in preference order, BCP 47 lookup (drop trailing subtags one at a time), then primary language (`zh-CN` → `zh-Hans`), then the source locale.
- `translate(d, values?)`: the text in the current locale; `values` (`Record<string, string | number>`) override by placeholder name the values captured by msg; dates are milliseconds.

## Catalog sync and check (`lith-i18n`)

```sh
node packages/i18n/compiler/cli.mjs src/main.tsx --sync          # update the .po of each catalog from the source
node packages/i18n/compiler/cli.mjs src/main.tsx --sync --clean  # also delete obsolete (#~) entries
node packages/i18n/compiler/cli.mjs src/main.tsx --i18n-check    # CI: writes nothing; exit code 1 if a catalog is stale or has errors
```

- The program is what the entries reach through imports, re-exports, `import("…")` and `new URL("…", import.meta.url)`, by relative paths and aliases (`imports` of package.json, `paths` of the nearest tsconfig.json). Imports by package name are not followed. The configuration comes from the package.json nearest to the first entry that has `lith.locales`. Extraction uses the same macro as the build,
  so msgid, context and catalog directory match the build exactly.
- `--sync`: one .po per catalog and non-source locale (no .po for the source locale; the msgid is the sentence). Order = order of first appearance in the program (the same as the build's id order).
  Existing translations, translator comments (`# …`) and flags (`#, fuzzy`) are kept; `#.` is `comment`; `#:` lists the files that use the message (relative to package.json,
  without line numbers). Entries no longer in the source are written as `#~` and their translations come back with the message. A new message has an empty msgstr,
  reported after the sync as missing according to `lith.i18n.missing`. `--clean` lists how many entries it will delete from each .po before writing.
- Plurals are written in the ICU expression of `msgstr`. On a gettext `msgid_plural` or `msgstr[n]` (obsolete `#~` entries included), `--sync` reports I18N001 with the line and leaves all catalogs unchanged.
- `--i18n-check`: a sync result that differs from disk is I18N007 (stale catalog), listed together with all I18N001–004 (a build stops at the first error).

## Build diagnostics

| Code | Meaning |
|---|---|
| I18N001 | ICU syntax error (an ICU string in the source, or a translation in a `.po` / the `.po` file itself) |
| I18N002 | missing translation (error or warning according to `lith.i18n.missing`) |
| I18N003 | the placeholders or `<Trans>` tags of a translation do not match the source message (extra, dropped, or text used as a number) |
| I18N004 | incomplete plural categories (by the CLDR categories of the locale, e.g. ru needs one / few / many / other; the source message is checked against the source locale) |
| I18N005 | wrong use of a macro (`t` used as a value, forms not an object literal, unknown style or category, file outside catalogs …) |
| I18N006 | `t` at module top level: it is evaluated once at load, before a locale is chosen, and `setLocale` does not recompute it. Use `msg` and `translate` where it is shown |
| I18N007 | (`--i18n-check` only) catalog out of sync with the source: run `--sync` |
| I18N008 | (`lith-i18n` only) a relative import or alias (`#x`, `@/x`, from `paths`) finds no file, or the argument of `import()` is not a constant string: the pages still in use are unknown, so no catalog is changed |

A macro error is front end TSS0011 (compilation stops) and a warning is TSS0018; the location is in the original source.

## Tests

```sh
node --test --test-concurrency=4 packages/i18n/test/*.test.mjs
node tests/lapis-probe/run-traces.mjs --filter i18n --dev --jobs 4     # or --release
```
