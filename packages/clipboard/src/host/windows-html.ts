// CF_HTML ("HTML Format"): UTF-8 with a header of byte offsets (StartHTML / EndHTML / StartFragment / EndFragment).
function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/** CF_HTML: the header's byte offsets count from its first byte; the fragment sits between the two comments. */
export function cfHtml(html: string): Uint8Array {
  const pad = (n: number): string => String(n).padStart(10, "0");
  const head = "Version:0.9\r\nStartHTML:0000000000\r\nEndHTML:0000000000\r\nStartFragment:0000000000\r\nEndFragment:0000000000\r\n";
  const before = "<html><body>\r\n<!--StartFragment-->";
  const after = "<!--EndFragment-->\r\n</body></html>";
  const start = head.length;
  const fragStart = start + utf8(before).length;
  const fragEnd = fragStart + utf8(html).length;
  const end = fragEnd + utf8(after).length;
  const header = "Version:0.9\r\nStartHTML:" + pad(start) + "\r\nEndHTML:" + pad(end) + "\r\nStartFragment:" + pad(fragStart) +
    "\r\nEndFragment:" + pad(fragEnd) + "\r\n";
  return utf8(header + before + html + after);
}

/** The fragment of a CF_HTML block (the whole HTML when the fragment offsets are missing). */
export function cfHtmlFragment(bytes: Uint8Array): string {
  let length = bytes.indexOf(0);
  if (length < 0) length = bytes.length;
  const text = new TextDecoder().decode(bytes.subarray(0, length));
  const offset = (key: string): number => {
    const m = new RegExp("^" + key + ":(-?\\d+)", "m").exec(text);
    return m === null ? -1 : Number(m[1]);
  };
  const decode = (from: number, to: number): string => new TextDecoder().decode(bytes.subarray(from, to));
  const fs = offset("StartFragment"), fe = offset("EndFragment");
  if (fs >= 0 && fe >= fs && fe <= length) return decode(fs, fe);
  const hs = offset("StartHTML"), he = offset("EndHTML");
  if (hs >= 0 && he >= hs && he <= length) return decode(hs, he);
  return text;
}

