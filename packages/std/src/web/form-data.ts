// The body of Request.formData() / Response.formData(): multipart/form-data and application/x-www-form-urlencoded
// (Fetch §5.3), with limits, since the bytes come from outside.

import { Uint8Array, __utf8Encode } from "../binary/buffer.js";
import { __rt_taGetU8 } from "../collections/dataview.js";
import { File, FormData } from "../binary/blob.js";
import { RangeError, TypeError } from "../values/errors.js";
import { __utf8Decode } from "../text/text-encoding.js";
import { URLSearchParams, decodeURIComponent } from "../url/url-search-params.js";

// The whole body, the number of fields, and the header lines of one part.
export const __FORM_MAX_BYTES = 134217728;
const MAX_FIELDS = 10000;
const MAX_PART_HEADERS = 16384;

const CR = 13;
const LF = 10;
const DASH = 45;

function invalid(): TypeError { return new TypeError("Failed to parse body as FormData."); }
function tooMany(): RangeError { return new RangeError("Form has more than 10000 fields"); }

// The parameters of a header value, `; name=value` or `; name="value"`. In a Content-Disposition a quoted value keeps its
// backslashes, as browsers write them; elsewhere a backslash quotes the next character. The last one of a name counts, as in Node.
function parameter(header: string, name: string, backslash: boolean): string | null {
  let i = header.indexOf(";");
  let found: string | null = null;
  while (i >= 0) {
    i++;
    const eq = header.indexOf("=", i);
    if (eq < 0) return found;
    const key = header.substring(i, eq).trim().toLowerCase();
    i = eq + 1;
    let value = "";
    if (header[i] === '"') {
      i++;
      while (i < header.length && header[i] !== '"') {
        if (backslash && header[i] === "\\" && i + 1 < header.length) i++;
        value += header.charAt(i);
        i++;
      }
      if (i >= header.length) return null;
      i = header.indexOf(";", i);
    } else {
      const end = header.indexOf(";", i);
      value = header.substring(i, end < 0 ? header.length : end).trim();
      i = end;
    }
    if (key === name) found = value;
  }
  return found;
}

function unescapeName(s: string): string {
  return s.replaceAll("%0A", "\n").replaceAll("%0D", "\r").replaceAll("%22", '"');
}

// RFC 8187 `filename*=UTF-8''a%20b`.
function extended(value: string): string {
  const quote = value.lastIndexOf("'");
  if (!value.toLowerCase().startsWith("utf-8'") || quote < 6) throw invalid();
  try { return decodeURIComponent(value.substring(quote + 1)); } catch { throw invalid(); }
}

// Whether what[skip..] is at `at`.
function matches(bytes: Uint8Array, at: number, what: Uint8Array, skip: number): boolean {
  if (at + what.length - skip > bytes.length) return false;
  for (let i = skip; i < what.length; i++) if (__rt_taGetU8(bytes, at + i - skip) !== __rt_taGetU8(what, i)) return false;
  return true;
}

// Where `what`, which starts with CR, is next (-1: nowhere).
function find(bytes: Uint8Array, from: number, what: Uint8Array): number {
  let at = bytes.indexOf(CR, from);
  while (at >= 0 && !matches(bytes, at, what, 0)) at = bytes.indexOf(CR, at + 1);
  return at;
}

function multipart(bytes: Uint8Array, boundary: string): FormData {
  const form = new FormData();
  const delimiter = __utf8Encode("\r\n--" + boundary);
  const blank = __utf8Encode("\r\n\r\n");
  // the first delimiter needs no line before it; what comes before it is dropped (RFC 2046 §5.1.1)
  let at = delimiter.length - 2;
  if (!matches(bytes, 0, delimiter, 2)) {
    const first = find(bytes, 0, delimiter);
    if (first < 0) throw invalid();
    at = first + delimiter.length;
  }
  let fields = 0;
  while (true) {
    if (__rt_taGetU8(bytes, at) === DASH && __rt_taGetU8(bytes, at + 1) === DASH) return form;
    if (__rt_taGetU8(bytes, at) !== CR || __rt_taGetU8(bytes, at + 1) !== LF) throw invalid();
    // the CRLF of the delimiter line stays in view: a part without header lines is `\r\n\r\n` at once
    const end = find(bytes, at, blank);
    if (end < 0) throw invalid();
    if (end - at > MAX_PART_HEADERS) throw new RangeError("Form part has more than 16384 bytes of headers");
    if (++fields > MAX_FIELDS) throw tooMany();
    let name: string | null = null;
    let fileName: string | null = null;
    let type = "text/plain";
    for (const line of __utf8Decode(bytes.subarray(at, end), true).split("\r\n")) {
      if (line === "") continue;
      const colon = line.indexOf(":");
      if (colon <= 0) throw invalid();
      const key = line.substring(0, colon).toLowerCase();
      const value = line.substring(colon + 1).trim();
      if (key === "content-type") type = value;
      else if (key === "content-disposition") {
        if (value.split(";")[0]!.trim().toLowerCase() !== "form-data") throw invalid();
        name = parameter(value, "name", false);
        const plain = parameter(value, "filename", false);
        const other = parameter(value, "filename*", false);
        fileName = other !== null ? extended(other) : plain === null ? null : unescapeName(plain);
      }
    }
    if (name === null) throw invalid();
    const start = end + 4;
    const stop = find(bytes, start, delimiter);
    if (stop < 0) throw invalid();
    const body = bytes.subarray(start, stop);
    const key = unescapeName(name);
    if (fileName === null) form.append(key, __utf8Decode(body, true));
    else form.append(key, new File([body], fileName, { type }));
    at = stop + delimiter.length;
  }
}

function urlencoded(bytes: Uint8Array): FormData {
  // counted first: the pairs take far more memory than their bytes
  let pairs = 1;
  for (let i = bytes.indexOf(38); i >= 0; i = bytes.indexOf(38, i + 1)) if (++pairs > MAX_FIELDS) throw tooMany();
  const form = new FormData();
  for (const pair of new URLSearchParams(__utf8Decode(bytes, true)).__list) form.append(pair[0]!, pair[1]!);
  return form;
}

export function __parseForm(bytes: Uint8Array, contentType: string | null): FormData {
  if (bytes.length > __FORM_MAX_BYTES) throw new RangeError("Body exceeds size limit"); // a body made from memory
  const essence = contentType === null ? "" : contentType.split(";")[0]!.trim().toLowerCase();
  if (essence === "application/x-www-form-urlencoded") return urlencoded(bytes);
  if (essence !== "multipart/form-data") {
    throw new TypeError('Content-Type was not one of "multipart/form-data" or "application/x-www-form-urlencoded".');
  }
  const boundary = parameter(contentType!, "boundary", true);
  if (boundary === null || boundary === "" || boundary.length > 70) throw invalid();
  return multipart(bytes, boundary);
}
