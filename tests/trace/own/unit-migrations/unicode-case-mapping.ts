// Enumerate every changed mapping. Omitted scalars map to themselves in both directions.
for (let start = 0; start <= 0x10ffff; start += 256) {
  const changes: string[] = [];
  for (let code = start; code < start + 256; code++) {
    if (code >= 0xd800 && code <= 0xdfff) continue;
    const text = String.fromCodePoint(code);
    const upper = text.toUpperCase();
    const lower = text.toLowerCase();
    if (upper !== text || lower !== text) changes.push(code + "=" + upper + "/" + lower);
  }
  if (changes.length > 0) console.log(changes.join(" "));
}
