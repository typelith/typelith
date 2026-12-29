#!/usr/bin/env node
// lith-i18n: sync and check of .po files.
//
//   node packages/i18n/compiler/cli.mjs <entry.ts(x)>… --sync [--clean]   update each catalog's .po from the source (new messages get empty translations, removed ones become #~)
//   node packages/i18n/compiler/cli.mjs <entry.ts(x)>… --i18n-check       write nothing: list stale catalogs (I18N007) and all catalog problems
//
// Configuration comes from the package.json nearest to the first entry that has lith.locales (the rule of lith.macros). Program = the closure of the entries through relative paths and aliases.
// Exit codes: 0 no errors; 1 errors (source errors, errors among catalog problems, stale catalogs under --i18n-check); 2 usage error.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { readConfig, ConfigError } from './config.mjs';
import { programFiles, extract, syncCatalogs, writeCatalogs } from './sync.mjs';
import { PoError } from '../src/po.ts';

export function findConfig(entry) {
  for (let dir = dirname(resolve(entry)); ; dir = dirname(dir)) {
    const file = join(dir, 'package.json');
    if (existsSync(file) && JSON.parse(readFileSync(file, 'utf8')).lith?.locales !== undefined) return file;
    if (dirname(dir) === dir) return undefined;
  }
}

/** One run; returns { code, lines } (lines are diagnostics; the first column is error / warning / info). print receives each line as it appears. */
export function run(args, { cwd = process.cwd(), print = () => {} } = {}) {
  const lines = [];
  const say = (line) => {
    lines.push(line);
    print(line);
  };
  const stop = (code, ...last) => {
    last.forEach(say);
    return { code, lines };
  };
  const entries = args.filter((a) => !a.startsWith('--')).map((a) => resolve(cwd, a));
  const flags = new Set(args.filter((a) => a.startsWith('--')));
  const unknown = [...flags].filter((f) => !['--sync', '--clean', '--i18n-check'].includes(f));
  const sync = flags.has('--sync');
  const check = flags.has('--i18n-check');
  if (entries.length === 0 || unknown.length > 0 || sync === check || (flags.has('--clean') && !sync)) {
    return stop(2, 'usage: lith-i18n <entry.ts(x)>… (--sync [--clean] | --i18n-check)', ...unknown.map((f) => `unknown option ${f}`));
  }
  const show = (f) => relative(cwd, f) || f;
  const configFile = findConfig(entries[0]);
  if (configFile === undefined) return stop(1, `error: no package.json with "lith": { "locales": … } above ${show(entries[0])}`);
  let config;
  try {
    config = readConfig(configFile);
  } catch (e) {
    if (e instanceof ConfigError) return stop(1, `error: ${e.message}`);
    throw e;
  }
  let failed = false;
  const program = programFiles(entries);
  const { messages, problems, errors } = program.errors.length > 0 ? { errors: program.errors } : extract(program.files, config);
  for (const e of errors) {
    failed = true;
    const m = /^(.*?):(\d+):(\d+): (?:(I18N\d+): )?([\s\S]*)$/.exec(e);
    say(m ? `error ${m[4] ?? 'syntax'}: ${show(m[1])}:${m[2]}:${m[3]}: ${m[5]}` : `error ${e}`);
  }
  if (errors.length > 0) return { code: 1, lines };
  let results;
  try {
    results = syncCatalogs(config, messages, { clean: flags.has('--clean'), files: program.files });
  } catch (e) {
    if (e instanceof PoError) return stop(1, `error I18N001: ${e.message}`);
    throw e;
  }
  if (sync) {
    // Say what will be deleted, then write.
    for (const r of results) if (r.deleted > 0) say(`info ${show(r.file)}: deleting ${r.deleted} unused entr${r.deleted === 1 ? 'y' : 'ies'}`);
    for (const r of writeCatalogs(results)) {
      say(`info ${show(r.file)}: ${r.before === undefined ? 'created' : 'updated'} (${r.added.length} new, ${r.obsolete.length} obsolete)`);
    }
  } else {
    for (const r of results) {
      if (r.before === r.after) continue;
      failed = true;
      const what = r.before === undefined ? 'does not exist' : `is out of date (${r.added.length} new, ${r.obsolete.length} obsolete${r.added.length + r.obsolete.length === 0 ? ', order or references changed' : ''})`;
      say(`error I18N007: ${show(r.file)} ${what}: run lith-i18n --sync`);
    }
  }
  // Catalog problems (after the sync: the empty translation of a new message counts as missing, per lith.i18n.missing).
  let after = problems;
  if (sync) {
    const again = extract(program.files, config);
    for (const e of again.errors) say(`error ${e}`);
    if (again.errors.length > 0) failed = true;
    after = again.problems ?? [];
  }
  for (const p of after) {
    if (p.severity === 'error') failed = true;
    say(`${p.severity} ${p.code}: ${show(p.file)}:${p.line}:${p.column}: ${p.message}`);
  }
  say(`info ${messages.length} message(s), ${results.length} catalog file(s), ${after.filter((p) => p.severity === 'error').length} error(s), ${after.filter((p) => p.severity !== 'error').length} warning(s)`);
  return { code: failed ? 1 : 0, lines };
}

if (import.meta.main) {
  const { code } = run(process.argv.slice(2), { print: (l) => (l.startsWith('info') ? process.stdout : process.stderr).write(l + '\n') });
  process.exit(code);
}
