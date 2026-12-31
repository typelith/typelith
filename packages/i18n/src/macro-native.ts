// @typelith/i18n/macro of a native build: the names of macro.d.ts, expanded by lith-macro.ts. The Web build has macro.d.ts and its Vite plugin.
// What the expansions call: a module that imports only this file evaluates it first.
import './internal.js';
export { date, msg, num, plural, select, selectOrdinal, t, Trans } from './lith-macro.js' with { type: 'macro' };
export type { MacroDescriptor, PluralForms } from './macro.d.ts';
