// Loader hooks that run subset TS directly on the Node host (`node --import <this file> x.ts`) without building first:
//   resolve: `lith:<name>` maps to host-node/src/lith/<name>.mjs;
//   relative imports are written `./x.js` (the native compiler resolves them that way too) and fall back to the same-named `.ts` when the `.js` does not exist;
//   `.ts` itself goes to Node's own loader (native type stripping): compiler sources allow only erasable TS syntax (tsconfig.erasable.json, enforced by the tsc of the gates),
//   so there is no per-file TypeScript transpile (it cost 1.8–2.7 s per process); checking is the job of the `tsc --noEmit` gate.
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

// A test file in the repository: archives another branch left behind are found before it starts, not by every program in it. The
// parent of `node --test` does not load this module, so each file asks.
const archives = new URL('../../../tools/build/archive-seen.mjs', import.meta.url);
if (process.env.NODE_TEST_CONTEXT && !process.env.LITH_ARCHIVES_CHECKED && /\.test\.m?[jt]s$/.test(process.argv[1] ?? '') && existsSync(archives)) await (await import(archives)).beforeTest(process.argv[1]);

const LITH_MODULES = new URL('./lith/', import.meta.url);
const HOOK_GUARD = Symbol.for('lith.host-node.ts-loader');

if (!globalThis[HOOK_GUARD]) {
globalThis[HOOK_GUARD] = true;
registerHooks({
  resolve(specifier, context, nextResolve) {
    // lith:<name>: a std module on the native host; the Node host maps it to host-node/src/lith/<name>.mjs (an error if absent, never silently ignored)
    if (specifier.startsWith('lith:')) {
      const url = new URL(`${specifier.slice(5)}.mjs`, LITH_MODULES);
      return { url: url.href, shortCircuit: true, format: 'module' };
    }
    const conds = context.conditions ?? [];
    const nextContext = conds.includes('lith-node')
      ? context
      : { ...context, conditions: ['lith-node', ...conds] };
    try {
      return nextResolve(specifier, nextContext);
    } catch (error) {
      if (error?.code === 'ERR_MODULE_NOT_FOUND' && /^\.{1,2}\//.test(specifier) && specifier.endsWith('.js')) {
        return nextResolve(`${specifier.slice(0, -3)}.ts`, nextContext);
      }
      throw error;
    }
  },
  load(url, context, nextLoad) {
    // Macro packages installed under node_modules/ ship erasable .ts entries; Node's default loader blocks type-stripping inside node_modules/.
    const file = url.startsWith('file:') ? fileURLToPath(url) : ''; // without the query typed-macro.mjs reloads a file under
    if (file.endsWith('.ts') && url.includes('/node_modules/')) {
      const source = stripTypeScriptTypes(readFileSync(file, 'utf8'));
      return { format: 'module', source, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});
}
