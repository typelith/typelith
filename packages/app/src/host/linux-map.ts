// Pure helpers of the Linux app host: POSIX locale variables → the Locale contract, XDG paths and the Desktop Entry
// text of an autostart file (no bus, no files; unit-tested).
import type { AutostartStatus, Locale } from "../contract.d.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** A POSIX locale name ("de_DE.UTF-8@euro") as a BCP 47 tag ("de-DE"); null for C / POSIX / empty. */
export function tagOf(name: string | undefined): string | null {
  if (name === undefined || name === "" || name === "C" || name === "POSIX" || name.startsWith("C.")) return null;
  const base = name.split(".", 1)[0]!.split("@", 1)[0]!;
  return base === "" ? null : base.replaceAll("_", "-");
}

/** The language the user asked for: LC_ALL, LC_MESSAGES, LANGUAGE (first entry), LANG, then the system locale ("LANG=…"). */
export function languageOf(env: Env, system: readonly string[] = []): string {
  const fromSystem = system.find(s => s.startsWith("LANG="))?.slice(5);
  for (const candidate of [env["LC_ALL"], env["LC_MESSAGES"], env["LANGUAGE"]?.split(":", 1)[0], env["LANG"], fromSystem]) {
    const tag = tagOf(candidate);
    if (tag !== null) return tag;
  }
  return "en-US"; // C / POSIX
}

/** BCP 47 region subtag (2 ASCII letters or 3 digits, skipping extlang/script, stopping at extensions), uppercased. */
function regionOf(tag: string): string | undefined {
  const parts = tag.split("-");
  for (let i = 1; i < parts.length; i++) {
    const p = parts[i]!;
    if (p.length === 1) break;
    if (/^[A-Za-z]{2}$/.test(p) || /^[0-9]{3}$/.test(p)) return p.toUpperCase();
  }
  return undefined;
}

/** Region of the measurement locale (LC_ALL, LC_MEASUREMENT, LANG): US-style, UK-style, else metric. */
export function measurementOf(env: Env, language: string): Locale["measurementSystem"] {
  const tag = tagOf(env["LC_ALL"]) ?? tagOf(env["LC_MEASUREMENT"]) ?? tagOf(env["LANG"]) ?? language;
  const region = regionOf(tag);
  if (region === undefined) return null;
  if (region === "US" || region === "LR" || region === "MM") return "us";
  return region === "GB" ? "uk" : "metric";
}

/** TZ ("Europe/Berlin", ":Europe/Berlin") → the zone name; null for an unset or POSIX-rule TZ. */
export function zoneOf(tz: string | undefined): string | null {
  if (tz === undefined) return null;
  const name = tz.startsWith(":") ? tz.slice(1) : tz;
  return /^[A-Za-z_+\-0-9]+(\/[A-Za-z_+\-0-9]+)*$/.test(name) && name !== "" ? name : null;
}

/** org.gnome.desktop.interface clock-format: "24h" → true, "12h" → false, anything else unknown. */
export function clockOf(format: string | undefined): boolean | null {
  return format === "24h" ? true : format === "12h" ? false : null;
}

/**
 * The 12-hour clock default of a language tag when the desktop has no clock-format setting: the English-speaking regions
 * and the other locales whose conventional short time is a 12-hour one. A convention table, not a lookup in CLDR.
 */
export function clockFor(language: string): boolean {
  const lang = (language.split("-")[0] ?? "").toLowerCase();
  const region = regionOf(language) ?? "";
  if (lang === "en") return region !== "" && !["US", "CA", "AU", "NZ", "PH", "IN"].includes(region);
  if (lang === "es") return !["MX", "CO", "US"].includes(region);
  return !["ar", "hi", "ko", "bn", "ur", "fil"].includes(lang);
}

/** A name safe as a file name and a Desktop Entry id. Letters of every script stay: two programs with Chinese names are two programs. */
export function entryName(name: string): string {
  const clean = name.replace(/[\x00-,/:-@[-^`{-\x7f]+/g, "-").replace(/^[.-]+/, "");
  return clean === "" ? "app" : clean;
}

/** The names of files written by programs whose entryName kept ASCII letters only: they are found and replaced. */
export function oldEntryName(name: string): string {
  const clean = name.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[.-]+/, "");
  return clean === "" ? "app" : clean;
}

/** One Exec word per the Desktop Entry spec: quoted when it holds a reserved character, with `"`, `` ` ``, `$`, `\` escaped. */
export function execWord(word: string): string {
  if (/[\r\n\0]/.test(word)) throw new TypeError("Invalid desktop Exec word");
  if (word !== "" && !/[ \t\n"'\\><~|&;$*?#()`%]/.test(word)) return word;
  // Quoted for Exec; the file then reads it as a string value first, which takes one level of backslashes.
  return '"' + word.replace(/(["`$\\])/g, "\\$1").replaceAll("\\", "\\\\").replaceAll("%", "%%") + '"';
}

/** The autostart .desktop text for `exec` with `args`. */
export function autostartEntry(name: string, exec: string, args: readonly string[]): string {
  if (/[\r\n\0]/.test(name)) throw new TypeError("Invalid desktop Name");
  return `[Desktop Entry]\nType=Application\nName=${name}\nExec=${[exec, ...args].map(execWord).join(" ")}\nX-GNOME-Autostart-enabled=true\n`;
}

/** Whether the autostart text `text` starts `exec`, with whatever arguments. */
export function starts(text: string, exec: string): boolean {
  const word = "Exec=" + execWord(exec);
  return text.split("\n").some(line => line === word || line.startsWith(word + " "));
}

/** The status of an autostart file's text (undefined = no file). */
export function autostartStatusOf(text: string | undefined): AutostartStatus {
  if (text === undefined) return "disabled";
  return /^Hidden=true$/m.test(text) || /^X-GNOME-Autostart-enabled=false$/m.test(text) ? "disabled" : "enabled";
}

/** A file URI for an absolute path (the characters URL leaves alone in a path but a URI reader would not). */
export function fileUri(path: string): string {
  const escaped = path.replaceAll("%", "%25").replaceAll("#", "%23").replaceAll("?", "%3F");
  return new URL("file://" + escaped).href;
}

/** What the arguments of a launch name, by a desktop file (%U, %F) or by hand: files (paths, file: URLs) and links (every other URL).
 *  An argument that is neither, an option or a subcommand, is left out. `isFile` gets absolute paths. */
export function launchTargets(args: readonly string[], cwd: string, isFile: (path: string) => boolean): { files: string[]; urls: string[] } {
  const files: string[] = [];
  const urls: string[] = [];
  for (const arg of args) {
    const path = arg.startsWith("/") ? arg : `${cwd}/${arg}`;
    const url = URL.canParse(arg) ? new URL(arg) : null;
    if (url?.protocol === "file:") {
      const local = localPath(url);
      if (local !== null && isFile(local)) files.push(local);
    } else if (arg !== "" && isFile(path)) files.push(path);
    else if (url !== null) urls.push(arg);
  }
  return { files, urls };
}

/** The path of a file: URL; null when it names another machine or is badly encoded. */
function localPath(url: URL): string | null {
  if (url.hostname !== "" && url.hostname !== "localhost") return null;
  try { return decodeURIComponent(url.pathname); } catch { return null; }
}
