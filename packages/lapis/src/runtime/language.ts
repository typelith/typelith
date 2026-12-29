import { mountedHosts, onRootMount } from './runtime.js';

let language: string | undefined;
onRootMount(host => { if (language !== undefined) host.setLanguage?.(language); });
/** The language the app is shown in (BCP 47, `'zh-Hans'`), for all windows; empty follows the system again. Chinese, Japanese and
 *  Korean glyphs (Linux, Android), the screen reader (Linux) and `<html lang>` (Web) follow it. `@typelith/i18n/lapis` calls it for you. */
export function setLanguage(tag: string): void {
  language = tag;
  for (const host of mountedHosts()) host.setLanguage?.(tag);
}
