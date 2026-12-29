export interface LapisI18nViteOptions {
  /** package.json with lith.locales (relative to the Vite root; default: searched upward from root) */
  config?: string;
  /** Directories or files scanned for messages (relative to the Vite root; default root) */
  include?: string[];
  /** Runtime package (default @typelith/i18n) */
  runtime?: string;
}
/** Minimal shape of a Vite plugin (no dependency on vite types). */
export interface LapisI18nVitePlugin {
  name: 'lith-i18n';
  enforce: 'pre';
  [hook: string]: unknown;
}
/** Virtual module id of the message catalog (the macro imports it into every file that uses @typelith/i18n). */
export const CATALOG: 'virtual:lith/i18n';
/** May the file use the macro (it mentions @typelith/i18n) */
export function mayUseI18n(text: string): boolean;
/** Goes before @lapisui/compiler/vite: plugins: [i18n(), lapis()] */
export default function i18n(options?: LapisI18nViteOptions): LapisI18nVitePlugin;
