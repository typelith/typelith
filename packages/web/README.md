# Using the lith standard library in Vite

In the app's `vite.config.ts`, place the check before Lapis expands JSX.

```ts
import { lith } from "@typelith/web/vite";
import lapis from "@lapisui/compiler/vite";

export default { plugins: [lith(), lapis({ include: ["src"] })] };
```

Development and build both check the sources and dependencies. The plugin turns off Vite's automatic dependency pre-bundling,
so dependencies are checked file by file. CommonJS dependencies that need pre-bundling can be named in
`optimizeDeps.include`; list only packages that do not depend on `lith:*`.

- `lith:crypto` provides synchronous `hash`, `createHash`, `Hash` (`update`, `digest()`,
  `digest("hex")`), supporting `sha256` and `SHA-256`. It also provides `toHex`, `randomBytes`,
  `randomInt`, `randomUUIDv7` and `timingSafeEqual`. `SecretKey`, ciphers, KDFs, HMAC, signatures
  and key agreement are unavailable in the browser shim (a JS engine cannot lock or reliably clear
  key memory; use `crypto.subtle` for browser keys). The comparison walks all bytes of equal length;
  JS engines do not guarantee constant execution time. Hex output needs browser support for `Uint8Array.toHex()`.
- `lith:encoding` provides `TextLineStream`, `JsonLinesStream`, `ServerSentEventStream`,
  `HexEncoderStream` and `HexDecoderStream`.
- `lith:path` provides POSIX and Windows path operations, including `posix` and `win32`.
  `resolve`, `relative` and file URL conversion, which depend on the working directory, are unavailable.
- `lith:serde` supports `codec`, `decode`, `safeDecode`, `encode` and `SerdeError`.
  JSON, JSON5, CBOR and TOML are read and written; YAML and dotenv are read only. Temporal types need browser Temporal.
  YAML reads only a single-document configuration subset: block and flow collections, multi-line plain and quoted scalars, `|` and `>` block text;
  no tags, anchors, aliases, directives, `?` explicit keys or tab indentation.

Read namespace members directly and avoid passing a whole namespace to other functions.
Unsupported literal algorithms are build errors; dynamic algorithm names are checked at the call.
Problems of one file are reported together, for example

```text
src/offline.ts:2:10: lith:fs readFileSync does not work in a browser
```

## Using lith:serde in the browser

```ts
import { codec, json } from "lith:serde";
import type { User } from "#db/app";

const users = codec<User[]>(json, { unknownFields: "ignore" });
const result = users.safeDecode(text);
if (!result.ok) console.warn(result.error.path, result.error.offset, result.error.message);
```

The plugin searches upward from the calling file's directory for the nearest `tsconfig.json`.
Without a project file it uses the Typelith single-file defaults. A project configuration can use `"extends": "@typelith/tsconfig"` to turn on the required checker options.
Without `compilerOptions.lib` the default is `["ESNext", "lith.web", "lith"]`.
The Typelith front end does not load TypeScript's `DOM` lib (TSS0002). A Vite project can keep its DOM configuration and
name `lith({ tsconfig: "./lith.json" })` in `vite.config.ts` (relative to the working directory of the process).
If the app already turns on the required checker options, `lith.json` can extend the app configuration and override the lib list.

```json
{
  "extends": "./tsconfig.app.json",
  "compilerOptions": { "lib": ["ESNext", "lith.web", "lith"] }
}
```

The build machine needs a built `lith`, whose type checker answers the plugin: `bin/lith` under `LITH_HOME`, or that of the checkout.

The compiler resolves types and options; the browser loads only the read / write plans and the formats used. Type files of `#db/*` must be generated before the build,
and `import type` does not put them into the browser bundle. Call these four functions directly, with concrete types and a static options object.
Passing a function as a value or using an undetermined type parameter is a build error.
When a type file changes during development, the plugin tells Vite to reload the modules whose read / write plans changed.
A JSON `offset` is a zero-based token position; for syntax errors the position is in the error message.
