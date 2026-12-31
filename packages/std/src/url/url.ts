import { internal } from "lith:internal:core";
import { __PlatformObject, __fields, type __Shown } from "../values/platform.js";
import { TypeError } from "../values/errors.js";
import { SET_USERINFO, encodeString, parseUrlencoded, usv, URLSearchParams } from "./url-search-params.js";
import {
  normalizedDriveLetter, S_SCHEME_START, S_HOST, S_HOSTNAME, S_PORT, S_PATH_START, S_QUERY, S_FRAGMENT, basicParse,
  parseApi,
} from "./url-parser.js";

// URL and URLSearchParams (WHATWG URL Standard).
// The parser is the standard state machine (basic URL parser, with state override, used by the property setters), with RFC 3492 Punycode and UTS #46
// nontransitional IDNA mapping; results match Node (ada). The only deviation:
// - No object URLs for blob: (URL.createObjectURL).
// Input is processed by code point; lone surrogates become U+FFFD as in USVString.

// ---- Record and state machine -----------------------------------------------------------------------------------------------------

export function specialPort(scheme: string): number {
  if (scheme === "http" || scheme === "ws") return 80;
  if (scheme === "https" || scheme === "wss") return 443;
  if (scheme === "ftp") return 21;
  return -1;
}

export function isSpecialScheme(scheme: string): boolean {
  return scheme === "file" || specialPort(scheme) >= 0;
}

export class UrlRecord {
  scheme = "";
  username = "";
  password = "";
  host: string | null = null;
  port = -1; // -1 = null
  path: string[] = [];
  opaque = false; // opaque path (mailto:, data:): path has only one item
  query: string | null = null;
  fragment: string | null = null;

  copy(): UrlRecord {
    const r = new UrlRecord();
    r.scheme = this.scheme; r.username = this.username; r.password = this.password; r.host = this.host; r.port = this.port;
    r.path = this.path.slice(0); r.opaque = this.opaque; r.query = this.query; r.fragment = this.fragment;
    return r;
  }
  special(): boolean { return isSpecialScheme(this.scheme); }
  credentials(): boolean { return this.username !== "" || this.password !== ""; }
  shorten(): void {
    if (this.scheme === "file" && this.path.length === 1 && normalizedDriveLetter(this.path[0]!)) return;
    if (this.path.length > 0) this.path.pop();
  }
  pathString(): string {
    if (this.opaque) return this.path[0]!;
    let out = "";
    for (let i = 0; i < this.path.length; i++) out += "/" + this.path[i]!;
    return out;
  }
  serialize(excludeFragment: boolean): string {
    let out = this.scheme + ":";
    if (this.host !== null) {
      out += "//";
      if (this.credentials()) {
        out += this.username;
        if (this.password !== "") out += ":" + this.password;
        out += "@";
      }
      out += this.host;
      if (this.port >= 0) out += ":" + this.port;
    } else if (!this.opaque && this.path.length > 1 && this.path[0] === "") out += "/.";
    out += this.pathString();
    if (this.query !== null) out += "?" + this.query;
    if (!excludeFragment && this.fragment !== null) out += "#" + this.fragment;
    return out;
  }
}

// Trailing spaces of an opaque path after query / fragment are removed (spec "strip trailing spaces from an opaque path")
export function stripTrailingSpaces(url: UrlRecord): void {
  if (!url.opaque || url.fragment !== null || url.query !== null) return;
  const s = url.path[0]!;
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 0x20) end--;
  if (end < s.length) url.path[0] = s.substring(0, end);
}

// ---- URL --------------------------------------------------------------------------------------------------------------

function urlString(x: unknown): string {
  return x instanceof URL ? x.href : usv(x);
}

@internal
export class URL extends __PlatformObject {
  __rec: UrlRecord;
  __dirty = false;
  __params: URLSearchParams | null = null;

  // URL.parse passes the record it has already parsed (one parse, one stringification of each argument).
  constructor(url: unknown, base?: unknown) {
    super();
    const r = url instanceof UrlRecord ? url : parseApi(urlString(url), base === undefined ? undefined : urlString(base));
    if (r === null) throw new TypeError("Invalid URL");
    this.__rec = r;
  }

  static canParse(url: unknown, base?: unknown): boolean {
    return parseApi(urlString(url), base === undefined ? undefined : urlString(base)) !== null;
  }

  static parse(url: unknown, base?: unknown): URL | null {
    const r = parseApi(urlString(url), base === undefined ? undefined : urlString(base));
    return r === null ? null : new URL(r);
  }

  // A nonempty list only needs serialization when the query becomes observable.
  // Removing the last pair can immediately change an opaque pathname.
  @internal __paramsChanged(empty: boolean): void {
    this.__dirty = !empty;
    if (empty) {
      this.__rec.query = null;
      stripTrailingSpaces(this.__rec);
    }
  }

  @internal __flushParams(): void {
    if (this.__dirty) {
      this.__rec.query = this.__params!.toString();
      this.__dirty = false;
    }
  }

  @internal __syncParams(): void {
    this.__dirty = false;
    const sp = this.__params;
    if (sp !== null) sp.__list = parseUrlencoded(this.__rec.query === null ? "" : this.__rec.query!);
  }

  get href(): string { this.__flushParams(); return this.__rec.serialize(false); }
  set href(v: string) {
    const r = basicParse(usv(v), null, null, 0);
    if (r === null) throw new TypeError("Invalid URL");
    this.__rec = r;
    this.__syncParams();
  }

  get origin(): string {
    const r = this.__rec;
    if (r.scheme === "blob") {
      if (!r.opaque && r.path.length === 0) return "null";
      const inner = basicParse(r.pathString(), null, null, 0);
      if (inner !== null && (inner.scheme === "http" || inner.scheme === "https")) {
        return inner.scheme + "://" + inner.host! + (inner.port >= 0 ? ":" + inner.port : "");
      }
      return "null";
    }
    if (r.scheme === "file" || !r.special()) return "null";
    return r.scheme + "://" + r.host! + (r.port >= 0 ? ":" + r.port : "");
  }

  get protocol(): string { return this.__rec.scheme + ":"; }
  set protocol(v: string) {
    const copy = this.__rec.copy();
    if (basicParse(usv(v) + ":", null, copy, S_SCHEME_START) !== null) this.__rec = copy;
  }

  get username(): string { return this.__rec.username; }
  set username(v: string) {
    const r = this.__rec;
    if (r.host === null || r.host === "" || r.scheme === "file") return;
    r.username = encodeString(usv(v), SET_USERINFO, false);
  }

  get password(): string { return this.__rec.password; }
  set password(v: string) {
    const r = this.__rec;
    if (r.host === null || r.host === "" || r.scheme === "file") return;
    r.password = encodeString(usv(v), SET_USERINFO, false);
  }

  get host(): string {
    const r = this.__rec;
    if (r.host === null) return "";
    return r.port >= 0 ? r.host! + ":" + r.port : r.host!;
  }
  set host(v: string) {
    if (this.__rec.opaque) return;
    basicParse(usv(v), null, this.__rec, S_HOST);
  }

  get hostname(): string { return this.__rec.host === null ? "" : this.__rec.host!; }
  set hostname(v: string) {
    if (this.__rec.opaque) return;
    const copy = this.__rec.copy();
    if (basicParse(usv(v), null, copy, S_HOSTNAME) !== null) this.__rec = copy;
  }

  get port(): string { return this.__rec.port >= 0 ? "" + this.__rec.port : ""; }
  set port(v: string) {
    const r = this.__rec;
    if (r.host === null || r.host === "" || r.scheme === "file") return;
    const s = usv(v);
    if (s === "") {
      r.port = -1;
      return;
    }
    const copy = r.copy();
    if (basicParse(s, null, copy, S_PORT) !== null) this.__rec = copy;
  }

  get pathname(): string { return this.__rec.pathString(); }
  set pathname(v: string) {
    if (this.__rec.opaque) return;
    const copy = this.__rec.copy();
    copy.path = [];
    if (basicParse(usv(v), null, copy, S_PATH_START) !== null) this.__rec = copy;
  }

  get search(): string {
    this.__flushParams();
    const q = this.__rec.query;
    return q === null || q === "" ? "" : "?" + q;
  }
  set search(v: string) {
    const r = this.__rec;
    let s = usv(v);
    if (s === "") {
      r.query = null;
      this.__syncParams();
      stripTrailingSpaces(r);
      return;
    }
    if (s.charCodeAt(0) === 0x3f) s = s.substring(1);
    const copy = r.copy();
    copy.query = "";
    if (basicParse(s, null, copy, S_QUERY) !== null) this.__rec = copy;
    this.__syncParams();
  }

  get searchParams(): URLSearchParams {
    let sp = this.__params;
    if (sp === null) {
      sp = new URLSearchParams();
      if (this.__rec.query !== null) sp.__list = parseUrlencoded(this.__rec.query!);
      sp.__url = this;
      this.__params = sp;
    }
    return sp;
  }

  get hash(): string {
    const f = this.__rec.fragment;
    return f === null || f === "" ? "" : "#" + f;
  }
  set hash(v: string) {
    const r = this.__rec;
    let s = usv(v);
    if (s === "") {
      r.fragment = null;
      if (!this.__dirty) stripTrailingSpaces(r);
      return;
    }
    if (s.charCodeAt(0) === 0x23) s = s.substring(1);
    const copy = r.copy();
    copy.fragment = "";
    if (basicParse(s, null, copy, S_FRAGMENT) !== null) this.__rec = copy;
  }

  toString(): string { return this.href; }
  toJSON(): string { return this.href; }
  get "@@toStringTag"(): string { return "URL"; }
  @internal override __shown(): __Shown {
    return __fields("URL", ["href", this.href, "origin", this.origin, "protocol", this.protocol, "username", this.username, "password", this.password, "host", this.host, "hostname", this.hostname,
      "port", this.port, "pathname", this.pathname, "search", this.search, "searchParams", this.searchParams, "hash", this.hash], "URL {}");
  }
}

export {
  URL as __lib_URL,
};
