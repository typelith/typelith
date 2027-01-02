#!/usr/bin/env node
// Entry point of all generation steps. A file whose content did not change is not rewritten (writes go to a temporary file that is then renamed).
//   node tools/gen.mjs                 run every step except ui-font and ui-icons
//   node tools/gen.mjs --only a,b      run only these steps
//   node tools/gen.mjs --check         check that generated files are up to date
//   node tools/gen.mjs --only ui-font --font <ttf> [--mono] | --only ui-icons --icons <package>
//
// Steps (order is dependency order):
//   abi             crates/lith-abi (Cargo) → abi.gen.json + layout-hash.gen.ts of the compiler
//   rt              crates/lith-abi/abi.gen.json → packages/std/internal-runtime.d.ts + primitives.d.ts (tools/codegen/gen-rt-bindings.ts)
//   internal-system the toolchain's abi-manifest.json → packages/std/internal-system.d.ts and types/lith-native-quickjs.d.ts (skipped without that archive unless named)
//   dts             implementations of the public platform modules (public entries of PLATFORM_MODULE_TABLE) → packages/std/lith-modules.d.ts (for editors; compilation does not read it)
//   cell-width      the character widths of Node's util.inspect → packages/std/src/text/cell-width.gen.ts
//   jni-class       what writes the Java classes of `jni` (packages/std/src/lith/jni-class.ts), for applications for Android → packages/compiler/src/driver/packaging/jni-class.gen.ts
//   sab             tools/wire/sab-schemas.ts → the *.gen.ts of packages and *.gen.rs of crates (tools/wire/sab-codegen.ts)
//   lapis-wire      tools/wire/constants.ts and crates/lapis-host/gen-keys.mjs → the constants and key tables of Lapis in Rust, C and TypeScript
//   checker         crates/lith-checker/api.txt and the constants that the front end names → both sides of the native module of the checker (tools/wire/checker-gen.mjs); named, it asks Rust for the values
//   checker-module  the archive of the native compiler → the declarations of lith:native:checker and lith:native:compiler for tsc (skipped without that archive unless named)
//   napi, style-fields, ui-font, ui-icons   the generator scripts under tools/
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const r = p => join(ROOT, p);

const STEPS = [
  {
    name: 'abi',
    // What crates/lith-abi/build.rs makes of the sources, checked in for tools that run without Cargo. --check compiles nothing:
    // the manifest test of the crate compares the copies.
    run: async ({ check }) => {
      if (check) return new Map();
      const built = execFileSync('cargo', ['build', '-q', '-p', 'lith-abi', '--message-format=json'], { cwd: ROOT, encoding: 'utf8' });
      const { out_dir: out } = built.split('\n').filter(Boolean).map(line => JSON.parse(line))
        .find(m => m.reason === 'build-script-executed' && m.package_id.includes('/crates/lith-abi#'));
      return new Map([['crates/lith-abi/abi.gen.json', 'abi.json'], ['packages/compiler/src/driver/toolchain/layout-hash.gen.ts', 'layout-hash.gen.ts']]
        .map(([copy, name]) => [r(copy), readFileSync(join(out, name), 'utf8')]));
    },
  },
  {
    name: 'rt',
    run: async () => {
      const { runtimeBindingFiles } = await import('./codegen/gen-rt-bindings.ts');
      const abi = JSON.parse(readFileSync(r('crates/lith-abi/abi.gen.json'), 'utf8'));
      return new Map([...runtimeBindingFiles(abi)].map(([file, text]) => [r(file), text]));
    },
  },
  {
    name: 'internal-system',
    run: async ({ explicit = false } = {}) => {
      const { toolchain } = await import('./lib/toolchain.mjs');
      const { triple, libDir: dir } = toolchain();
      const archive = join(dir, 'abi-manifest.json');
      if (!explicit && !existsSync(archive)) return new Map();
      const { appDeclarations, appModulesOf } = await import('../packages/compiler/src/driver/project/app-modules.ts');
      const { shardIndex } = await import('../packages/compiler/src/driver/toolchain/archive.ts');
      const { rows } = shardIndex(dir, triple, readFileSync(join(dir, 'manifest.json'), 'utf8'), readFileSync(archive, 'utf8'));
      const modules = appModulesOf(rows);
      // The native modules of the standard library, each with the declarations that the compiler makes of its rows
      return new Map([['lith:internal:system', 'packages/std/internal-system.d.ts'], ['lith:native:quickjs', 'packages/std/types/lith-native-quickjs.d.ts']].map(([specifier, file]) => {
        const app = modules.find(mod => mod.specifier === specifier);
        if (!app) throw new Error(`${archive}: no manifest rows of ${specifier}`);
        return [r(file), appDeclarations(app)];
      }));
    },
  },
  {
    name: 'dts',
    run: async () => {
      const g = await import('./codegen/gen-dts.mjs');
      return new Map([[g.MODULES_DTS, await g.generateModulesDts()]]);
    },
  },
  {
    name: 'jni-class',
    run: async () => {
      const { jniClassModule } = await import('./wire/jni-class-gen.mjs');
      return new Map([[r('packages/compiler/src/driver/packaging/jni-class.gen.ts'), jniClassModule()]]);
    },
  },
  {
    name: 'cell-width',
    run: async () => {
      const { cellWidthModule } = await import('./codegen/gen-cell-width.mjs');
      return new Map([[r('packages/std/src/text/cell-width.gen.ts'), cellWidthModule()]]);
    },
  },
  {
    name: 'sab',
    run: async () => {
      const { sabGeneratedFiles } = await import('./wire/sab-codegen.ts');
      return new Map([...sabGeneratedFiles()].map(([file, text]) => [r(file), text]));
    },
  },
  {
    name: 'lapis-wire',
    run: async () => {
      const { lapisWireFiles } = await import('./wire/constants.ts');
      const { keyFiles, keys } = await import('../crates/lapis-host/gen-keys.mjs');
      const { cursors } = JSON.parse(readFileSync(r('crates/lapis/style-fields.json'), 'utf8'));
      return new Map([...lapisWireFiles({ keys, cursors }), ...keyFiles].map(([file, text]) => [r(file), text]));
    },
  },
  {
    name: 'checker',
    run: async (options) => {
      const { checkerFiles } = await import('./wire/checker-gen.mjs');
      return new Map([...await checkerFiles(options)].map(([file, text]) => [r(file), text]));
    },
  },
  {
    name: 'checker-module',
    run: async ({ explicit = false } = {}) => {
      const { hostTriple } = await import('../packages/compiler/src/util/target.ts');
      const { declaringArchive, NAME } = await import('./build/checker-archive.mjs');
      const archive = declaringArchive() ?? r(join('out/checker', hostTriple(process.platform, process.arch) ?? 'none', NAME));
      if (!explicit && !existsSync(archive)) return new Map();
      return checkerDeclarations(readFileSync(archive), archive);
    },
  },
];

// Font and icon sources come from outside the checkout. Request these steps explicitly
// with --only ui-font --font <ttf> [--mono] or --only ui-icons --icons <package>.
export const scripts = {
  napi: 'codegen/napi-gen',
  'style-fields': 'lapis/gen-style-fields',
  'ui-font': 'lapis/gen-ui-font',
  'ui-icons': 'lapis/gen-ui-icons',
};

/**
 * The declaration files of the modules in an archive with the checker, and their texts. The archive can be that of stage 1, which has the
 * runtime of the previous generation and so perhaps another ABI. Nothing is linked with it here: the row of the runtime is not looked at,
 * whose layout readLiblithManifest checks for everybody who compiles or links.
 */
export async function checkerDeclarations(archive, file) {
  const { appDeclarations, appModulesOf } = await import('../packages/compiler/src/driver/project/app-modules.ts');
  const { archiveManifest } = await import('../packages/compiler/src/driver/toolchain/archive.ts');
  const files = { 'lith:native:checker': 'packages/compiler/src/fe/checker/native.gen.d.ts', 'lith:native:compiler': 'packages/host-native/src/native.gen.d.ts' };
  const modules = appModulesOf(archiveManifest(archive, file));
  return new Map(Object.entries(files).map(([specifier, path]) => {
    const module = modules.find(m => m.specifier === specifier);
    if (module === undefined) throw new Error(`${file} has no module ${specifier}`);
    return [r(path), appDeclarations(module)];
  }));
}

export async function generate(only, check = false, inputs = {}) {
  for (const name of only ?? []) {
    if (!Object.hasOwn(scripts, name) && !STEPS.some(step => step.name === name)) throw new Error("Unknown generation step: " + name);
  }
  for (const step of STEPS) {
    if (only ? !only.includes(step.name) : step.explicit) continue;
    const { emit } = await import('./lib/generated.mjs');
    for (const [file, text] of await step.run({ explicit: Boolean(only), check })) {
      const changed = emit(file, text, check);
      if (!check) console.log(`${step.name.padEnd(11)} ${relative(ROOT, file)}${changed ? ' (written)' : ' (unchanged)'}`);
    }
  }
  for (const [name, script] of Object.entries(scripts)) {
    const external = name === 'ui-font' || name === 'ui-icons';
    if (only ? !only.includes(name) : external) continue;
    const args = name === 'ui-font' ? [...(inputs.mono ? ['--mono'] : []), inputs.font]
      : name === 'ui-icons' ? [inputs.icons] : [];
    if (args.includes(undefined)) throw new Error(name + ' requires ' + (name === 'ui-font' ? '--font' : '--icons'));
    execFileSync(process.execPath, [r('tools/' + script + '.mjs'), ...args, ...(check ? ['--check'] : [])], { stdio: 'inherit' });
  }
}

if (import.meta.main) {
  const { options } = await import('./lib/cli.mjs');
  const args = options(process.argv.slice(2), ['only', 'font', 'icons'], ['check', 'mono']);
  await generate(args.only?.split(','), args.check, args);
}
