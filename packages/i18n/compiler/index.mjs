// @typelith/i18n/compiler: the syntax macro factory and catalog module generator of the Web (Vite) host; native builds use src/lith-macro.ts. The project's package.json:
//
//   "lith": { "locales": ["en", "zh-Hans"], "sourceLocale": "en",
//             "i18n": { "catalogs": "src/{dir}/locales/{locale}.po", "missing": "error" } }
//
// It runs before the JSX transform, because <Trans> is rewritten first. Option: runtime (runtime package, default @typelith/i18n).
// transform.mjs does the per-file rewrite; catalogModule generates the collection module (__lith_macro_i18n.ts): dense id constants + one message function table per locale.
import { readConfig } from './config.mjs';
import { transformI18n, constName } from './transform.mjs';
import { parseIcu, compileMessage } from './icu.mjs';

/** Macro module factory. */
export function syntaxMacro({ configFile, options = {} }) {
  const config = readConfig(configFile);
  const runtime = options?.runtime ?? '@typelith/i18n';
  return {
    name: 'i18n',
    applies: (file, text) => text.includes('@typelith/i18n'),
    transform: (input) => transformI18n(input, config, { runtime }),
    collectionsModule: (files) => catalogModule(files, config, { runtime }),
  };
}

/**
 * TS of the collection module. files are the per-file entries sorted by path (the host's order); messages get dense ids by first appearance, and one key (directory + context + msgid)
 * takes one id. Each locale has a loader returning the message function table indexed by id; a message without a translation uses the source-language function.
 */
export function catalogModule(files, config, { runtime = '@typelith/i18n' } = {}) {
  const messages = [];
  const seen = new Map();
  for (const f of files) for (const c of f.collections) {
    if (c.kind !== 'message' || seen.has(c.key)) continue;
    seen.set(c.key, messages.length);
    messages.push(c);
  }
  const lines = [
    '// @typelith/i18n: message catalog generated at compile time.',
    `import * as __f from ${JSON.stringify(runtime + '/internal')};`,
  ];
  messages.forEach((m, id) => lines.push(`export const ${constName(m.key)} = ${id};`));
  const loaders = [];
  config.locales.forEach((locale, li) => {
    const fns = messages.map((m) => {
      const slots = { s: new Map(m.slots.s.map((name, i) => [name, i])), n: new Map(m.slots.n.map((name, i) => [name, i])) };
      const tr = m.translations[locale];
      const useLocale = tr === undefined ? config.sourceLocale : locale;
      const { locals, body } = compileMessage(parseIcu(tr ?? m.id), useLocale, slots);
      const head = '(s: readonly string[], n: readonly number[]): string =>';
      return locals.length === 0 ? `${head} ${body}` : `${head} { ${locals.join(' ')} return ${body}; }`;
    });
    const name = `c${li}`;
    loaders.push(name);
    lines.push(`// ${locale}`);
    lines.push(`function ${name}(): __f.Catalog {`);
    lines.push(`  return [`);
    for (const fn of fns) lines.push(`    ${fn},`);
    lines.push(`  ];`);
    lines.push(`}`);
  });
  lines.push(`__f.register(${JSON.stringify(config.locales)}, ${config.locales.indexOf(config.sourceLocale)}, [${loaders.join(', ')}]);`);
  return lines.join('\n') + '\n';
}
