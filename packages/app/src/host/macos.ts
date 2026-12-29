// macOS: openUrl, through /usr/bin/open (LaunchServices). Everything else is still NOT_IMPLEMENTED (unimplemented.ts).
import type * as Contract from "../contract.d.ts";
import { spawn } from "lith:process";
import { checkUrl } from "./open-url.js";

export { info, dirs, openSettings, setBadge, revealFile, deepLinks, openItems, acquireSingleInstance, autostartStatus, setAutostart, requestReview, locale, watchLocale, beginCompletion, alert, confirm } from "./unimplemented.js";

/** False when no application takes the URL. */
export const openUrl: typeof Contract.openUrl = async url => {
  // An absolute URL with a scheme never reads as an option.
  const child = spawn("/usr/bin/open", [checkUrl(url)], { stdio: "ignore" });
  return (await child.exited).status === 0;
};
