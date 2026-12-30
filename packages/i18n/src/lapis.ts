import { refresh } from '@lapisui/core';
import { setLanguage } from '@lapisui/core/bridge';
import { i18n } from './index.js';

// The compiled catalog can register before or after this module runs.
function start(): void {
  setLanguage(i18n.locale);
  i18n.onLocaleChange = () => { setLanguage(i18n.locale); refresh(); };
}
if (i18n.locales.length) start(); else i18n.onLocaleChange = start;
export { i18n, I18n, translate, MessageDescriptor } from './index.js';
