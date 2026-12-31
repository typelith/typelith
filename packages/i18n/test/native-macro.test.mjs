// The native lith compiles a macro into a program of its own that runs inside the compiler. That program has to type-check against
// lith's library, its plural rules are the compiler's, and the program it expands into carries the Intl data of the project's locales.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { buildProgram, runProgram } from "../../compiler/test/support/build-program.mjs";

const PACKAGES = resolve(import.meta.dirname, "../..");

/** A project that depends on i18n; `files` are added to it. Returns its tsconfig and the path of the program to build. */
function project(t, lith, files) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-i18n-native-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const all = {
    "package.json": JSON.stringify({ name: "i18n-native", private: true, type: "module", dependencies: { "@typelith/i18n": "*" }, lith }),
    "tsconfig.json": JSON.stringify({
      extends: join(PACKAGES, "tsconfig/tsconfig.json"),
      compilerOptions: { target: "ESNext", module: "NodeNext", types: [], noEmit: true },
      files: ["main.ts"],
    }),
    ...files,
  };
  for (const [name, text] of Object.entries(all)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  mkdirSync(join(dir, "node_modules/@typelith"), { recursive: true });
  symlinkSync(join(PACKAGES, "i18n"), join(dir, "node_modules/@typelith/i18n"), "junction");
  return { dir, args: ["--project", join(dir, "tsconfig.json"), "-o", join(dir, "main")], exe: join(dir, "main") };
}

const failure = (args) => {
  try {
    buildProgram(args);
  } catch (error) {
    return error.stderr ?? error.message;
  }
  assert.fail("the build succeeded");
};

test("native: plural and number messages of a locale with four plural categories", (t) => {
  const { args, exe } = project(t, { locales: ["en", "pl"], sourceLocale: "en", i18n: { catalogs: "po/{locale}.po", missing: "error" } }, {
    "main.ts": `
import { num, plural, t } from "@typelith/i18n/macro";
import { i18n } from "@typelith/i18n";

function show(): void {
  console.log([1, 2, 5, 22].map((n) => t\`\${plural(n, { one: "# file", other: "# files" })}\`).join(", "));
  const total = 1234567;
  console.log(t\`total \${num(total)}\`);
}

show();
await i18n.setLocale("pl");
show();
`,
    "po/pl.po": `
msgid "{n, plural, one {# file} other {# files}}"
msgstr "{n, plural, one {# plik} few {# pliki} many {# plików} other {# pliku}}"

msgid "total {total, number}"
msgstr "razem {total, number}"
`,
  });
  buildProgram(args);
  assert.equal(runProgram(exe), [
    "1 file, 2 files, 5 files, 22 files", "total 1,234,567",
    "1 plik, 2 pliki, 5 plików, 22 pliki", "razem 1\u00a0234\u00a0567", "",
  ].join("\n"));
});

test("native: a locale without plural rules does not stop the build of a project with macros", (t) => {
  const { args, exe } = project(t, { locales: ["en", "la"] }, {
    // a macro program is loaded only for a program with a module of the package that declares a trigger
    "main.ts": 'import { t } from "@typelith/i18n/macro";\nfunction show(): void { console.log(t`one`); }\nshow();\n',
  });
  buildProgram(args);
  assert.equal(runProgram(exe), "one\n");
});

test("native: the catalogs can be named by an absolute path", (t) => {
  const { dir, args, exe } = project(t, {}, {
    "main.ts": 'import { t } from "@typelith/i18n/macro";\nimport { i18n } from "@typelith/i18n";\nfunction show(): void { console.log(t`one`); }\nawait i18n.setLocale("pl");\nshow();\n',
    "po/pl.po": 'msgid "one"\nmsgstr "jeden"\n',
  });
  const catalogs = join(dir, "po/{locale}.po");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "i18n-native", private: true, type: "module", dependencies: { "@typelith/i18n": "*" },
    lith: { locales: ["en", "pl"], macros: { "@typelith/i18n": { sourceLocale: "en", catalogs, missing: "error" } } } }));
  buildProgram(args);
  assert.equal(runProgram(exe), "jeden\n");
});

test("native: a macro that needs other Intl data while it compiles is refused", (t) => {
  const { dir, args } = project(t, { locales: ["en"] }, {
    "main.ts": 'import { format } from "formats/api";\nconsole.log(format());\n',
    "node_modules/formats/package.json": JSON.stringify({ name: "formats", type: "module", exports: { "./api": "./api.ts" } }),
    "node_modules/formats/api.ts": 'export { format } from "./macro.js" with { type: "macro" };\n',
    "node_modules/formats/macro.ts": 'import { defineMacro } from "@typelith/compiler/macro-sdk";\nexport const format = defineMacro<() => string>(() => { console.log(new Intl.NumberFormat("en").format(1)); });\n',
  });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "i18n-native", private: true, type: "module", dependencies: { formats: "*" }, lith: { locales: ["en"] } }));
  assert.match(failure(args), /a macro of this project uses Intl data that the compiler does not carry \(feature groups: number\)/);
});
