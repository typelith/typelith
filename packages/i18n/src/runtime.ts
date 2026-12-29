/** Formatting function of one message in one locale: s holds text / select values, n holds plural / number / date values (dates in milliseconds). */
export type MessageFn = (s: readonly string[], n: readonly number[]) => string;
/** Catalog of one locale: the index is the message id. */
export type Catalog = readonly MessageFn[];
export type CatalogLoader = () => Catalog;

class Catalogs {
  locales: readonly string[] = [];
  source = 0;
  loaders: readonly CatalogLoader[] = [];
  loaded: (Catalog | undefined)[] = [];
  registered = false;
  readonly keyIds = new Map<string, number>();
}

const catalogs = new Catalogs();

/** Called by the collection module at startup: locales (lith.locales of package.json), index of the source locale, and the catalog loader of each locale. */
export function register(locales: readonly string[], source: number, loaders: readonly CatalogLoader[]): void {
  if (catalogs.registered) throw new Error('@typelith/i18n: the catalogs are registered twice');
  catalogs.registered = true;
  catalogs.locales = locales;
  catalogs.source = source;
  catalogs.loaders = loaders;
  catalogs.loaded = locales.map((): Catalog | undefined => undefined);
  load(source);
  i18n.onLocaleChange?.();
}

function load(index: number): Catalog {
  const have = catalogs.loaded[index];
  if (have !== undefined) return have;
  const catalog = catalogs.loaders[index]!();
  catalogs.loaded[index] = catalog;
  return catalog;
}

function noCatalog(): Error {
  return new Error('@typelith/i18n: no message catalog (add "@typelith/i18n" to the dependencies in package.json)');
}

/** Register the dense message key → id table (emitted by @typelith/i18n t2-macro finalize prelude). */
export function registerKeys(keys: readonly string[]): void {
  catalogs.keyIds.clear();
  for (let i = 0; i < keys.length; i++) catalogs.keyIds.set(keys[i]!, i);
}

/** Resolve a message key to its dense integer catalog id. */
export function resolveKey(key: string): number {
  const id = catalogs.keyIds.get(key);
  if (id === undefined) throw new Error(`@typelith/i18n: unknown message key ${JSON.stringify(key)}`);
  return id;
}

/** Look up and format a message by its registered key (t2-macro expansion of t`...`). */
export function messageByKey(key: string, s: readonly string[], n: readonly number[]): string {
  return message(resolveKey(key), s, n);
}

/** Text of message id in the current locale. */
export function message(id: number, s: readonly string[], n: readonly number[]): string {
  return i18n.message(id, s, n);
}

function indexOf(locale: string): number {
  const want = locale.toLowerCase();
  for (let i = 0; i < catalogs.locales.length; i++) if (catalogs.locales[i]!.toLowerCase() === want) return i;
  return -1;
}

function language(tag: string): string {
  const dash = tag.indexOf('-');
  return (dash < 0 ? tag : tag.slice(0, dash)).toLowerCase();
}

/** Locale and catalog: `i18n.locale` etc. are plain reads (not tracked); each instance picks its locale and shares the lazily loaded read-only catalogs. */
export class I18n {
  private current: number | undefined;
  onLocaleChange: (() => void) | undefined;

  message(id: number, s: readonly string[], n: readonly number[]): string {
    if (!catalogs.registered) throw noCatalog();
    return load(this.current ?? catalogs.source)[id]!(s, n);
  }

  /** Current locale (spelled as in lith.locales). */
  get locale(): string {
    if (!catalogs.registered) throw noCatalog();
    return catalogs.locales[this.current ?? catalogs.source]!;
  }
  /** Locales the program supports (lith.locales of package.json, same order). */
  get locales(): readonly string[] {
    return catalogs.locales;
  }
  /** Source locale (lith.sourceLocale). */
  get sourceLocale(): string {
    if (!catalogs.registered) throw noCatalog();
    return catalogs.locales[catalogs.source]!;
  }
  /**
   * After the catalog is loaded, calls this session's onLocaleChange. A locale not in lith.locales
   * throws RangeError; the current locale does nothing.
   */
  async setLocale(locale: string): Promise<void> {
    if (!catalogs.registered) throw noCatalog();
    const index = indexOf(locale);
    if (index < 0) throw new RangeError(`@typelith/i18n: '${locale}' is not one of lith.locales (${catalogs.locales.join(', ')})`);
    if (index === (this.current ?? catalogs.source)) return;
    load(index);
    this.current = index;
    const notify = this.onLocaleChange;
    if (notify !== undefined) notify();
  }
  /**
   * Picks a supported locale from user preferences (such as navigator.languages). Tries them in order: first BCP 47 lookup (whole tag, then dropping trailing
   * subtags, case-insensitive), then by primary language (zh-CN → the first language that starts with zh); else the source locale.
   */
  negotiate(preferred: readonly string[]): string {
    if (!catalogs.registered) throw noCatalog();
    for (const p of preferred) {
      let tag = p;
      for (;;) {
        const i = indexOf(tag);
        if (i >= 0) return catalogs.locales[i]!;
        const dash = tag.lastIndexOf('-');
        if (dash < 0) break;
        tag = tag.slice(0, dash);
      }
      const lang = language(p);
      for (const l of catalogs.locales) if (language(l) === lang) return l;
    }
    return catalogs.locales[catalogs.source]!;
  }

  /**
   * Text in the current locale. values gives values by placeholder name (overriding those captured when msg was created): text / select placeholders take `${v}`, plural / number take the number,
   * date takes milliseconds.
   */
  translate(d: MessageDescriptor, values?: Record<string, string | number>): string {
    if (values === undefined) return this.message(d.id, d.s, d.n);
    const s: string[] = [];
    for (let i = 0; i < d.s.length; i++) {
      const v = values[d.sNames[i]!];
      s.push(v === undefined ? d.s[i]! : `${v}`);
    }
    const n: number[] = [];
    for (let i = 0; i < d.n.length; i++) {
      const v = values[d.nNames[i]!];
      n.push(v === undefined ? d.n[i]! : typeof v === 'number' ? v : Number(v));
    }
    return this.message(d.id, s, n);
  }
}

export const i18n = new I18n();

/**
 * A message to translate later (the result of msg`…` / msg({ … })): the id and the values captured at creation. sNames / nNames are the placeholder names of the slots; the values of translate
 * override by name.
 */
export class MessageDescriptor {
  constructor(
    id: number, s: readonly string[], n: readonly number[], sNames: readonly string[], nNames: readonly string[],
  ) {
    this.id = id;
    this.s = s;
    this.n = n;
    this.sNames = sNames;
    this.nNames = nNames;
  }
  readonly id: number;
  readonly s: readonly string[];
  readonly n: readonly number[];
  readonly sNames: readonly string[];
  readonly nNames: readonly string[];
}

export function translate(d: MessageDescriptor, values?: Record<string, string | number>): string {
  return i18n.translate(d, values);
}
