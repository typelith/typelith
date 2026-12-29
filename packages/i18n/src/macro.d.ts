// @typelith/i18n/macro: exists only at compile time. The macro (lith.macros of package.json) rewrites these calls into runtime calls that look up tables by dense integer id
// and removes the import; running without the macro throws.
import type { MessageDescriptor } from './internal.js';
import type { Child } from './rich.js';
// What the expansions call: a module that imports only this file evaluates it first.
import './internal.js';

/** The form with context / comment; message is a template literal (as in t`…`) or an ICU string (placeholder values from values or translate). */
export interface MacroDescriptor {
  readonly message: string;
  /** Distinguishes meanings of the same source sentence (msgctxt of .po). */
  readonly context?: string;
  /** Note for translators (the `#.` comment of .po). */
  readonly comment?: string;
  /** Values of placeholders in an ICU string (only when message is a string literal). */
  readonly values?: Record<string, string | number | Date>;
}

/** Text in the current locale: `t\`Hello ${name}\``. Must be called inside a function (use msg at module top level, I18N006). */
export declare function t(strings: TemplateStringsArray, ...values: readonly unknown[]): string;
export declare function t(descriptor: MacroDescriptor): string;
export declare function t(descriptor: MessageDescriptor): string;

/** A message translated later (allowed at module top level); get the text with translate(d) or t(d). */
export declare function msg(strings: TemplateStringsArray, ...values: readonly unknown[]): MessageDescriptor;
export declare function msg(descriptor: MacroDescriptor): MessageDescriptor;

export interface PluralForms {
  readonly zero?: string;
  readonly one?: string;
  readonly two?: string;
  readonly few?: string;
  readonly many?: string;
  readonly other: string;
  /** Exact match: `0: "none"` or `"=0": "none"`. */
  readonly [exact: number]: string;
}

/** `{count, plural, …}`; `#` in a branch is the number formatted for the current locale. */
export declare function plural(value: number, forms: PluralForms): string;
/** `{n, selectordinal, …}` (1st, 2nd, 3rd…). */
export declare function selectOrdinal(value: number, forms: PluralForms): string;
/** `{v, select, …}`; other is required. */
export declare function select(value: string, cases: { readonly other: string } & Readonly<Record<string, string>>): string;
/** `{n, number[, style]}`. */
export declare function num(value: number, style?: 'integer' | 'percent' | 'compact'): string;
/** `{d, date[, style]}`; d is a Date or milliseconds. */
export declare function date(value: Date | number, style?: 'short' | 'medium' | 'long' | 'full'): string;

/**
 * Rich text: `<Trans>Read <Text class="font-bold">the docs</Text>, {name}</Trans>` → msgid "Read <0>the docs</0>, {name}".
 * Elements are numbered as tags by appearance and translations may move them; the result is Lapis children. The only attributes are context / comment (string literals).
 */
export declare function Trans<T>(props: { readonly children?: Child<T>; readonly context?: string; readonly comment?: string }): Child<T>;
