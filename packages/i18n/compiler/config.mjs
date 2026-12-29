// i18n configuration, from package.json:
//   "lith": { "locales": ["en", "zh-Hans"], "sourceLocale": "en",
//             "i18n": { "catalogs": "src/{dir}/locales/{locale}.po", "missing": "error" } }
// lith.locales is the only list of locales (it also trims the ICU4X data). catalogs is relative to package.json: {locale} is the locale, {dir} is the path of the source file's
// directory relative to the part of the pattern before {dir} (src/a/b/x.tsx → src/a/b/locales/zh-Hans.po; without {dir} there is one catalog for the whole package).
// missing, for a missing translation: "error" (build fails), "warn" (warn, use the source language), "source" (use the source language silently); default "warn".
import { readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { PoIndexCache, PoError, catalogPattern } from '../src/po.ts';

import { missingPolicy } from '../src/missing.ts';

export class ConfigError extends Error {}

/** Reads the lith field of package.json → { locales, sourceLocale, catalogs, missing, configDir }. */
export function readConfig(configFile) {
  const json = JSON.parse(readFileSync(configFile, 'utf8'));
  const lith = json.lith ?? {};
  const where = `${configFile}: "lith"`;
  const locales = lith.locales;
  if (!Array.isArray(locales) || locales.length === 0 || !locales.every((l) => typeof l === 'string' && /^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$/.test(l)))
    throw new ConfigError(`${where}.locales must be a non-empty array of BCP 47 language tags (e.g. ["en", "zh-Hans"])`);
  if (new Set(locales.map((l) => l.toLowerCase())).size !== locales.length) throw new ConfigError(`${where}.locales lists a language twice`);
  for (const l of locales) {
    try {
      new Intl.PluralRules(l);
    } catch {
      throw new ConfigError(`${where}.locales: '${l}' is not a valid language tag`);
    }
  }
  const sourceLocale = lith.sourceLocale ?? locales[0];
  if (typeof sourceLocale !== 'string' || !locales.includes(sourceLocale)) throw new ConfigError(`${where}.sourceLocale ('${sourceLocale}') must be one of lith.locales`);
  const i18n = lith.i18n ?? {};
  const catalogs = i18n.catalogs ?? 'locales/{locale}.po';
  if (typeof catalogs !== 'string' || !catalogs.includes('{locale}')) throw new ConfigError(`${where}.i18n.catalogs must be a path pattern containing {locale}`);
  if (catalogs.indexOf('{dir}') !== catalogs.lastIndexOf('{dir}')) throw new ConfigError(`${where}.i18n.catalogs: {dir} may appear once`);
  const missing = missingPolicy(i18n.missing);
  if (!missing) throw new ConfigError(`${where}.i18n.missing must be one of "error", "warn", "source"`);
  return { locales, sourceLocale, catalogs, missing, configDir: dirname(configFile) };
}

/**
 * Catalog of a source file's directory: { name, file(locale) }. name is the relative path without {locale} (used in id keys and diagnostics); file is an absolute path.
 * undefined when the source file is not under the part before {dir}.
 */
export function catalogOf(config, sourceFile) {
  const rel = relative(config.configDir, sourceFile).split(sep).join('/');
  const pattern = catalogPattern(config.catalogs, rel);
  if (pattern === undefined) return undefined;
  return { name: pattern, file: (locale) => join(config.configDir, pattern.replace('{locale}', locale)) };
}

const cache = new PoIndexCache();

/** Reads a .po (cached by content) → { text, entries: Map<key, entry> }; text is undefined and there are no entries when the file does not exist. */
export function loadCatalog(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code !== 'ENOENT') throw new ConfigError(`${file}: cannot be read: ${e.message}`);
    return { text: undefined, entries: new Map() };
  }
  try {
    return { text, entries: cache.read(file, text) };
  } catch (e) {
    if (e instanceof PoError) throw new ConfigError(`${file}:${e.line}: I18N001: ${e.message}`);
    throw e;
  }
}
