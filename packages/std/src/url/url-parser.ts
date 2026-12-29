import { __StrBuf } from "../values/util.js";
import {
  fromCodePoint, isAsciiAlpha, isAsciiDigit, isAsciiAlnum, lowerAscii, SET_C0, SET_FRAGMENT, SET_QUERY,
  SET_SPECIAL_QUERY, SET_PATH, SET_USERINFO, encodeCodePoint, encodeString,
} from "./url-search-params.js";
import { parseHost } from "./url-host.js";
import { specialPort, isSpecialScheme, UrlRecord } from "./url.js";

export const EOF = -1;

function driveLetter(s: string): boolean {
  return s.length === 2 && isAsciiAlpha(s.charCodeAt(0)) && (s.charCodeAt(1) === 0x3a || s.charCodeAt(1) === 0x7c);
}
export function normalizedDriveLetter(s: string): boolean {
  return s.length === 2 && isAsciiAlpha(s.charCodeAt(0)) && s.charCodeAt(1) === 0x3a;
}
function startsWithDriveLetter(input: string, p: number): boolean {
  const n = input.length - p;
  if (n < 2) return false;
  if (!isAsciiAlpha(input.charCodeAt(p)) || (input.charCodeAt(p + 1) !== 0x3a && input.charCodeAt(p + 1) !== 0x7c)) return false;
  if (n === 2) return true;
  const c = input.charCodeAt(p + 2);
  return c === 0x2f || c === 0x5c || c === 0x3f || c === 0x23;
}
function singleDot(s: string): boolean { return s === "." || s.toLowerCase() === "%2e"; }
function doubleDot(s: string): boolean {
  const l = s.toLowerCase();
  return l === ".." || l === ".%2e" || l === "%2e." || l === "%2e%2e";
}

export const S_SCHEME_START = 1;
const S_SCHEME = 2;
const S_NO_SCHEME = 3;
const S_SPECIAL_RELATIVE_OR_AUTHORITY = 4;
const S_PATH_OR_AUTHORITY = 5;
const S_RELATIVE = 6;
const S_RELATIVE_SLASH = 7;
const S_SPECIAL_AUTHORITY_SLASHES = 8;
const S_SPECIAL_AUTHORITY_IGNORE_SLASHES = 9;
const S_AUTHORITY = 10;
export const S_HOST = 11;
export const S_HOSTNAME = 12;
export const S_PORT = 13;
const S_FILE = 14;
const S_FILE_SLASH = 15;
const S_FILE_HOST = 16;
export const S_PATH_START = 17;
const S_PATH = 18;
const S_OPAQUE_PATH = 19;
export const S_QUERY = 20;
export const S_FRAGMENT = 21;

// Keep offsets in UTF-16 units, copying only when preprocessing changes the input.
function preprocess(s: string, trim: boolean): string {
  let start = 0;
  let end = s.length;
  if (trim) {
    while (start < end && s.charCodeAt(start) <= 0x20) start++;
    while (end > start && s.charCodeAt(end - 1) <= 0x20) end--;
  }
  let out: __StrBuf | null = null;
  for (let i = start; i < end; i++) {
    const c = s.charCodeAt(i);
    if (c !== 9 && c !== 10 && c !== 13) continue;
    if (out === null) out = new __StrBuf(end - start);
    out.range(s, start, i);
    start = i + 1;
  }
  if (out === null) return start === 0 && end === s.length ? s : s.substring(start, end);
  out.range(s, start, end);
  return out.done();
}

/**
 * The basic URL parser (§4.4). Without override: parses input against base into a new record (null on failure).
 * With override (url given): changes url in place from that state; returns url, or null when the setter should do nothing.
 */
export function basicParse(input: string, base: UrlRecord | null, given: UrlRecord | null, override: number): UrlRecord | null {
  input = preprocess(input, given === null);
  const url = given === null ? new UrlRecord() : given;
  let authorityStart = -1;
  let state = override !== 0 ? override : S_SCHEME_START;
  let buffer = "";
  let atSign = false;
  let insideBrackets = false;
  let passwordToken = false;
  let p = 0;
  const n = input.length;
  for (;;) {
    const c = p < n ? input.codePointAt(p)! : EOF;
    let advance = p + (c > 0xffff ? 2 : 1);
    switch (state) {
      case S_SCHEME_START:
        if (isAsciiAlpha(c)) {
          buffer += String.fromCharCode(lowerAscii(c));
          state = S_SCHEME;
        } else if (override === 0) {
          state = S_NO_SCHEME;
          advance = p;
        } else return null;
        break;
      case S_SCHEME:
        if (isAsciiAlnum(c) || c === 0x2b || c === 0x2d || c === 0x2e) {
          buffer += String.fromCharCode(lowerAscii(c));
        } else if (c === 0x3a) {
          if (override !== 0) {
            if (url.special() !== isSpecialScheme(buffer)) return null;
            if ((url.credentials() || url.port >= 0) && buffer === "file") return null;
            if (url.scheme === "file" && url.host === "") return null;
          }
          url.scheme = buffer;
          if (override !== 0) {
            if (url.port === specialPort(url.scheme)) url.port = -1;
            return url;
          }
          buffer = "";
          if (url.scheme === "file") state = S_FILE;
          else if (url.special() && base !== null && base.scheme === url.scheme) state = S_SPECIAL_RELATIVE_OR_AUTHORITY;
          else if (url.special()) state = S_SPECIAL_AUTHORITY_SLASHES;
          else if (p + 1 < n && input.charCodeAt(p + 1) === 0x2f) {
            state = S_PATH_OR_AUTHORITY;
            advance++;
          } else {
            url.opaque = true;
            url.path = [""];
            state = S_OPAQUE_PATH;
          }
        } else if (override === 0) {
          buffer = "";
          state = S_NO_SCHEME;
          advance = 0;
        } else return null;
        break;
      case S_NO_SCHEME:
        if (base === null || (base.opaque && c !== 0x23)) return null;
        if (base.opaque && c === 0x23) {
          url.scheme = base.scheme;
          url.path = base.path.slice(0);
          url.opaque = true;
          url.query = base.query;
          url.fragment = "";
          state = S_FRAGMENT;
        } else if (base.scheme !== "file") {
          state = S_RELATIVE;
          advance = p;
        } else {
          state = S_FILE;
          advance = p;
        }
        break;
      case S_SPECIAL_RELATIVE_OR_AUTHORITY:
        if (c === 0x2f && p + 1 < n && input.charCodeAt(p + 1) === 0x2f) {
          state = S_SPECIAL_AUTHORITY_IGNORE_SLASHES;
          advance++;
        } else {
          state = S_RELATIVE;
          advance = p;
        }
        break;
      case S_PATH_OR_AUTHORITY:
        if (c === 0x2f) state = S_AUTHORITY;
        else {
          state = S_PATH;
          advance = p;
        }
        break;
      case S_RELATIVE: {
        const b = base!;
        url.scheme = b.scheme;
        if (c === 0x2f) state = S_RELATIVE_SLASH;
        else if (url.special() && c === 0x5c) state = S_RELATIVE_SLASH;
        else {
          url.username = b.username; url.password = b.password; url.host = b.host; url.port = b.port;
          url.path = b.path.slice(0); url.query = b.query;
          if (c === 0x3f) {
            url.query = "";
            state = S_QUERY;
          } else if (c === 0x23) {
            url.fragment = "";
            state = S_FRAGMENT;
          } else if (c !== EOF) {
            url.query = null;
            url.shorten();
            state = S_PATH;
            advance = p;
          }
        }
        break;
      }
      case S_RELATIVE_SLASH:
        if (url.special() && (c === 0x2f || c === 0x5c)) state = S_SPECIAL_AUTHORITY_IGNORE_SLASHES;
        else if (c === 0x2f) state = S_AUTHORITY;
        else {
          const b = base!;
          url.username = b.username; url.password = b.password; url.host = b.host; url.port = b.port;
          state = S_PATH;
          advance = p;
        }
        break;
      case S_SPECIAL_AUTHORITY_SLASHES:
        if (c === 0x2f && p + 1 < n && input.charCodeAt(p + 1) === 0x2f) {
          state = S_SPECIAL_AUTHORITY_IGNORE_SLASHES;
          advance++;
        } else {
          state = S_SPECIAL_AUTHORITY_IGNORE_SLASHES;
          advance = p;
        }
        break;
      case S_SPECIAL_AUTHORITY_IGNORE_SLASHES:
        if (c !== 0x2f && c !== 0x5c) {
          state = S_AUTHORITY;
          advance = p;
        }
        break;
      case S_AUTHORITY:
        if (authorityStart < 0) authorityStart = p;
        if (c === 0x40) {
          if (atSign) {
            if (passwordToken) url.password += "%40";
            else url.username += "%40";
          }
          atSign = true;
          for (let i = authorityStart; i < p; i++) {
            const d = input.codePointAt(i)!;
            if (d > 0xffff) i++;
            if (d === 0x3a && !passwordToken) {
              passwordToken = true;
              continue;
            }
            const enc = encodeCodePoint(d, SET_USERINFO, false);
            if (passwordToken) url.password += enc;
            else url.username += enc;
          }
          authorityStart = advance;
        } else if (c === EOF || c === 0x2f || c === 0x3f || c === 0x23 || (url.special() && c === 0x5c)) {
          if (atSign && authorityStart === p) return null;
          advance = authorityStart;
          state = S_HOST;
        }
        break;
      case S_HOST:
      case S_HOSTNAME:
        if (override !== 0 && url.scheme === "file") {
          advance = p;
          state = S_FILE_HOST;
        } else if (c === 0x3a && !insideBrackets) {
          if (buffer === "") return null;
          if (override === S_HOSTNAME) return null;
          const h = parseHost(buffer, !url.special());
          if (h === null) return null;
          url.host = h;
          buffer = "";
          state = S_PORT;
        } else if (c === EOF || c === 0x2f || c === 0x3f || c === 0x23 || (url.special() && c === 0x5c)) {
          advance = p;
          if (url.special() && buffer === "") return null;
          else if (override !== 0 && buffer === "" && (url.credentials() || url.port >= 0)) return null;
          const h = parseHost(buffer, !url.special());
          if (h === null) return null;
          url.host = h;
          buffer = "";
          state = S_PATH_START;
          if (override !== 0) return url;
        } else {
          if (c === 0x5b) insideBrackets = true;
          if (c === 0x5d) insideBrackets = false;
          buffer += fromCodePoint(c);
        }
        break;
      case S_PORT:
        if (isAsciiDigit(c)) buffer += String.fromCharCode(c);
        else if (c === EOF || c === 0x2f || c === 0x3f || c === 0x23 || (url.special() && c === 0x5c) || override !== 0) {
          if (buffer !== "") {
            let port = 0;
            for (let i = 0; i < buffer.length; i++) {
              port = port * 10 + (buffer.charCodeAt(i) - 0x30);
              if (port > 65535) return null;
            }
            url.port = port === specialPort(url.scheme) ? -1 : port;
            buffer = "";
            if (override !== 0) return url;
          }
          if (override !== 0) return null;
          state = S_PATH_START;
          advance = p;
        } else return null;
        break;
      case S_FILE:
        url.scheme = "file";
        url.host = "";
        if (c === 0x2f || c === 0x5c) state = S_FILE_SLASH;
        else if (base !== null && base.scheme === "file") {
          url.host = base.host;
          url.path = base.path.slice(0);
          url.query = base.query;
          if (c === 0x3f) {
            url.query = "";
            state = S_QUERY;
          } else if (c === 0x23) {
            url.fragment = "";
            state = S_FRAGMENT;
          } else if (c !== EOF) {
            url.query = null;
            if (!startsWithDriveLetter(input, p)) url.shorten();
            else url.path = [];
            state = S_PATH;
            advance = p;
          }
        } else {
          state = S_PATH;
          advance = p;
        }
        break;
      case S_FILE_SLASH:
        if (c === 0x2f || c === 0x5c) state = S_FILE_HOST;
        else {
          if (base !== null && base.scheme === "file") {
            url.host = base.host;
            if (!startsWithDriveLetter(input, p) && base.path.length > 0 && normalizedDriveLetter(base.path[0]!)) url.path.push(base.path[0]!);
          }
          state = S_PATH;
          advance = p;
        }
        break;
      case S_FILE_HOST:
        if (c === EOF || c === 0x2f || c === 0x5c || c === 0x3f || c === 0x23) {
          advance = p;
          if (override === 0 && driveLetter(buffer)) state = S_PATH;
          else if (buffer === "") {
            url.host = "";
            if (override !== 0) return url;
            state = S_PATH_START;
          } else {
            let h = parseHost(buffer, !url.special());
            if (h === null) return null;
            if (h === "localhost") h = "";
            url.host = h;
            if (override !== 0) return url;
            buffer = "";
            state = S_PATH_START;
          }
        } else buffer += fromCodePoint(c);
        break;
      case S_PATH_START:
        if (url.special()) {
          state = S_PATH;
          if (c !== 0x2f && c !== 0x5c) advance = p;
        } else if (override === 0 && c === 0x3f) {
          url.query = "";
          state = S_QUERY;
        } else if (override === 0 && c === 0x23) {
          url.fragment = "";
          state = S_FRAGMENT;
        } else if (c !== EOF) {
          state = S_PATH;
          if (c !== 0x2f) advance = p;
        } else if (override !== 0 && url.host === null) url.path.push("");
        break;
      case S_PATH: {
        const slashLike = c === 0x2f || (url.special() && c === 0x5c);
        if (c === EOF || slashLike || (override === 0 && (c === 0x3f || c === 0x23))) {
          if (doubleDot(buffer)) {
            url.shorten();
            if (!slashLike) url.path.push("");
          } else if (singleDot(buffer) && !slashLike) url.path.push("");
          else if (!singleDot(buffer)) {
            if (url.scheme === "file" && url.path.length === 0 && driveLetter(buffer)) {
              buffer = buffer.charAt(0) + ":";
            }
            url.path.push(buffer);
          }
          buffer = "";
          if (c === 0x3f) {
            url.query = "";
            state = S_QUERY;
          }
          if (c === 0x23) {
            url.fragment = "";
            state = S_FRAGMENT;
          }
        } else buffer += encodeCodePoint(c, SET_PATH, false);
        break;
      }
      case S_OPAQUE_PATH:
        if (c === 0x3f) {
          url.query = "";
          state = S_QUERY;
        } else if (c === 0x23) {
          url.fragment = "";
          state = S_FRAGMENT;
        } else if (c === 0x20) {
          const next = p + 1 < n ? input.charCodeAt(p + 1)! : EOF;
          if (next === 0x3f || next === 0x23) url.path[0] = url.path[0]! + "%20";
          else url.path[0] = url.path[0]! + " ";
        } else if (c !== EOF) url.path[0] = url.path[0]! + encodeCodePoint(c, SET_C0, false);
        break;
      case S_QUERY:
        if ((override === 0 && c === 0x23) || c === EOF) {
          const set = url.special() ? SET_SPECIAL_QUERY : SET_QUERY;
          url.query = url.query! + encodeString(buffer, set, false);
          buffer = "";
          if (c === 0x23) {
            url.fragment = "";
            state = S_FRAGMENT;
          }
        } else if (c !== EOF) buffer += fromCodePoint(c);
        break;
      case S_FRAGMENT:
        if (c !== EOF) url.fragment = url.fragment! + encodeCodePoint(c, SET_FRAGMENT, false);
        break;
    }
    if (advance > n) break;
    p = advance;
  }
  return url;
}

export function parseApi(input: string, base: string | undefined): UrlRecord | null {
  let b: UrlRecord | null = null;
  if (base !== undefined) {
    b = basicParse(base, null, null, 0);
    if (b === null) return null;
  }
  return basicParse(input, b, null, 0);
}
