// Logical paths (@app virtual paths, theme lookup, font assets, recipe manifest) must be
// POSIX-style on every host even when `#sys/path` runs with `node:path.win32` semantics.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

import { macrosOf } from "./support/macro.mjs";
import { logicalMacroOptions, macroInputPath, physicalMacroInput } from "../../compiler/src/fe/macro-input.ts";
import { resolveTextResource } from "../../compiler/src/fe/spec/resources.ts";
import { buildFont, APP_SANS } from "../../../tests/lapis/assets-app/gen-fonts.mjs";
import { lapis, T } from "./support/lapis-segment.mjs";

const DIST_DIR = new URL("../dist/lapis-compiler/src/", import.meta.url);

function pathModuleDataUrl(flavor) {
  const src = `
import { ${flavor} as path } from "node:path";
export const sep = path.sep;
export const resolve = (...paths) => path.resolve(...paths);
export const join = (...paths) => path.join(...paths);
export const relative = (from, to) => path.relative(from, to);
export const dirname = (p) => path.dirname(p);
export const basename = (p, suffix) => path.basename(p, suffix);
export const extname = (p) => path.extname(p);
export const isAbsolute = (p) => path.isAbsolute(p);
export const rootOf = (p) => path.parse(p).root;
`;
  return `data:text/javascript;base64,${Buffer.from(src).toString("base64")}`;
}

async function loadWithPathFlavor(flavor) {
  const tag = `host-path=${flavor}`;
  const pathUrl = pathModuleDataUrl(flavor);
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      const parent = context.parentURL ?? "";
      if (parent.includes(tag)) {
        if (specifier === "#sys/path") return { url: pathUrl, shortCircuit: true };
        if (specifier.startsWith(".")) {
          const resolved = nextResolve(specifier, context);
          if (resolved.url.startsWith("file:")) {
            const url = new URL(resolved.url);
            url.searchParams.set("host-path", flavor);
            return { ...resolved, url: url.href };
          }
          return resolved;
        }
      }
      return nextResolve(specifier, context);
    },
  });
  try {
    const query = `?${tag}`;
    const [theme, assets, lithMacro, injectedPath] = await Promise.all([
      import(new URL(`theme.js${query}`, DIST_DIR).href),
      import(new URL(`assets.js${query}`, DIST_DIR).href),
      import(new URL(`lith-macro.js${query}`, DIST_DIR).href),
      import(pathUrl),
    ]);
    return { theme, assets, lithMacro: macrosOf(lithMacro), injectedPath };
  } finally {
    hooks.deregister();
  }
}

function createVirtualProject(physicalRoot, textFiles, assetFiles = new Map()) {
  const textReads = [];
  const assetReads = [];
  return {
    textReads,
    assetReads,
    project: {
      dir: "/@app",
      dev: false,
      locales: ["en"],
      readText(p) {
        // Real compiler gate: logical project paths must be POSIX (never win32 backslashes like "\@app\_").
        assert.ok(!p.includes("\\"), `non-POSIX macro path: ${p}`);
        const logical = macroInputPath(p);
        textReads.push(logical);
        const physical = physicalMacroInput(physicalRoot, logical);
        return textFiles.get(physical);
      },
      resolveText(spec, from) {
        assert.ok(!from.includes("\\"), `non-POSIX resolveText base: ${from}`);
        const base = from.slice(0, from.lastIndexOf("/")) || "/";
        return resolveTextResource(spec, base, (p) => {
          assert.ok(!p.includes("\\"), `non-POSIX macro path: ${p}`);
          const logical = macroInputPath(p);
          textReads.push(logical);
          const physical = physicalMacroInput(physicalRoot, logical);
          return textFiles.get(physical);
        }, ["import"]);
      },
      readAsset(p) {
        assert.ok(!p.includes("\\"), `non-POSIX macro asset path: ${p}`);
        const logical = macroInputPath(p);
        assetReads.push(logical);
        const physical = physicalMacroInput(physicalRoot, logical);
        const bytes = assetFiles.get(physical);
        if (bytes === undefined) return undefined;
        return { uri: `asset://logical:${logical}`, bytes };
      },
    },
  };
}

test("lapis-compiler theme, assets, and lith-macro produce identical logical results under path.win32 and path.posix", async () => {
  const posixMods = await loadWithPathFlavor("posix");
  const win32Mods = await loadWithPathFlavor("win32");

  // Prove the injected host path seam really exercises win32 semantics.
  assert.equal(posixMods.injectedPath.sep, "/");
  assert.equal(win32Mods.injectedPath.sep, "\\");
  assert.equal(win32Mods.injectedPath.join("/@app", "_"), "\\@app\\_");
  assert.throws(() => macroInputPath("C:\\Windows\\win.ini"), /macro input outside @app/);

  const fontBytes = buildFont(APP_SANS.regular);

  const runScenario = (mods, root) => {
    const summary = {};

    // 1. Minimal app without lith.theme.ts (reproduces the Windows tray test failure before the fix)
    {
      const vp = createVirtualProject(root, new Map([[`${root}/package.json`, '{"name":"tray-test"}']]));
      const loaded = mods.theme.loadTheme({
        entry: "/@app/_",
        root: "/@app",
        base: "/@app",
        readText: vp.project.readText,
        readAsset: vp.project.readAsset,
      });
      summary.noTheme = { theme: loaded.theme, themeFile: loaded.themeFile, reads: vp.textReads };
    }

    // 2. App without package.json or theme: stops at /@app instead of probing /package.json outside @app
    {
      const vp = createVirtualProject(root, new Map());
      const loaded = mods.theme.loadTheme({
        entry: "/@app/_",
        root: "/@app",
        base: "/@app",
        readText: vp.project.readText,
        readAsset: vp.project.readAsset,
      });
      summary.noPkg = { theme: loaded.theme, themeFile: loaded.themeFile, reads: vp.textReads };
    }

    // 3. package.json lith.theme + extends preset + relative font asset
    {
      const vp = createVirtualProject(
        root,
        new Map([
          [`${root}/package.json`, '{"name":"demo","lith":{"theme":"./kit/lith.theme.ts"}}'],
          [`${root}/node_modules/@lapisui/kit/theme.ts`, 'export default { colors: { brand: "#112233" } };'],
          [
            `${root}/kit/lith.theme.ts`,
            'import sans from "./fonts/AppSans.ttf";\nexport default { extends: ["@lapisui/kit/theme"], colors: { accent: "#445566" }, fonts: { sans: [sans] } };',
          ],
        ]),
        new Map([[`${root}/kit/fonts/AppSans.ttf`, fontBytes]]),
      );
      const loaded = mods.theme.loadTheme({
        entry: "/@app/_",
        root: "/@app",
        readText: vp.project.readText,
        readAsset: vp.project.readAsset,
      });
      summary.declaredTheme = {
        themeFile: loaded.themeFile,
        colors: [...loaded.theme.colors.entries()],
        fonts: [...loaded.theme.fonts.entries()].map(([k, v]) => [k, v.map((f) => ({ path: f.path, source: f.source, format: f.format }))]),
        textReads: vp.textReads,
        assetReads: vp.assetReads,
      };
    }

    // 4. Explicit sibling theme option rewritten by logicalMacroOptions (/@app/%2E%2E/shared/lith.theme.ts)
    {
      const opts = logicalMacroOptions(root, { theme: "../shared/lith.theme.ts" });
      const parentDir = root.slice(0, root.lastIndexOf("/"));
      const vp = createVirtualProject(
        root,
        new Map([[`${parentDir}/shared/lith.theme.ts`, 'export default { colors: { sky: "#0ea5e9" } };']]),
      );
      const loaded = mods.theme.loadTheme({
        entry: opts.theme,
        root: "/@app",
        theme: opts.theme,
        base: "/@app",
        readText: vp.project.readText,
      });
      summary.siblingTheme = {
        themeFile: loaded.themeFile,
        colors: [...loaded.theme.colors.entries()],
        reads: vp.textReads,
      };
    }

    // 5. Theme parse error label in virtual mode stays POSIX project-relative (no host cwd leak)
    {
      const vp = createVirtualProject(
        root,
        new Map([
          [`${root}/package.json`, '{"name":"bad"}'],
          [`${root}/lith.theme.ts`, "export default { unknownKey: 1 };"],
        ]),
      );
      let errMsg = "";
      try {
        mods.theme.loadTheme({ entry: "/@app/_", root: "/@app", base: "/@app", readText: vp.project.readText });
      } catch (e) {
        errMsg = e.message;
      }
      summary.themeError = errMsg;
    }

    // 6. Full lith-macro macro() + finalize() with virtual /@app project (JSX + theme + font + recipes)
    {
      const vp = createVirtualProject(
        root,
        new Map([
          [`${root}/package.json`, '{"name":"tray-app"}'],
          [
            `${root}/lith.theme.ts`,
            'import sans from "./fonts/AppSans.ttf";\nexport default { colors: { brand: "#336699" }, fonts: { sans: [sans] } };',
          ],
          [
            `${root}/node_modules/@lapisui/kit/recipes.json`,
            JSON.stringify({ version: 2, recipes: [{ name: "Brand", base: "bg-brand" }] }),
          ],
        ]),
        new Map([[`${root}/fonts/AppSans.ttf`, fontBytes]]),
      );
      const f = lapis("app:src/main.tsx");
      const site = f.jsx("@lapisui/core:src/dom/elements.ts#View", { class: f.str("flex p-4 bg-brand") });
      const macroCtx = f.run(mods.lithMacro.macro, site, { options: {}, project: vp.project });
      assert.deepEqual(macroCtx.diagnostics, []);

      const fin = lapis("lapis-compiler:$finalize");
      const finCtx = fin.run(mods.lithMacro.finalize, T.NO_NODE, {
        collections: f.w.collections(),
        options: {},
        project: vp.project,
      });
      assert.deepEqual(finCtx.diagnostics, []);

      summary.macroFlow = {
        collections: f.w.collections().map((c) => `${c.namespace}:${c.key}`),
        emitted: fin.calls().map(fin.target),
        textReads: vp.textReads,
        assetReads: vp.assetReads,
      };
    }

    // 7. assets.ts logical helpers: assetKind and describeFontAsset
    {
      let badFontErr = "";
      try {
        mods.assets.describeFontAsset("/@app/fonts/broken.ttf", () => ({ uri: "asset://x", bytes: new Uint8Array([0, 1, 2, 3]) }));
      } catch (e) {
        badFontErr = e.message;
      }
      summary.assets = {
        kinds: [
          mods.assets.assetKind("./fonts/AppSans.ttf?url"),
          mods.assets.assetKind("pkg/icons/logo.svg"),
          mods.assets.assetKind("./data/blob.bin"),
          mods.assets.assetKind("./notes.md", "bytes"),
        ],
        badFontErr,
      };
    }

    return summary;
  };

  const posixResult = runScenario(posixMods, "/workspace/app");
  const win32Result = runScenario(win32Mods, "C:/workspace/app");

  assert.deepEqual(win32Result, posixResult);
  assert.equal(win32Result.themeError.startsWith("lith.theme.ts: "), true, win32Result.themeError);
  assert.equal(win32Result.assets.badFontErr, "broken.ttf is not a TrueType / OpenType / WOFF font");
  assert.ok(win32Result.macroFlow.textReads.includes("@app/node_modules/@lapisui/kit/recipes.json"));
  assert.ok(win32Result.macroFlow.textReads.includes("@app/lith.theme.ts"));
  assert.ok(win32Result.macroFlow.assetReads.includes("@app/fonts/AppSans.ttf"));
});
