// tools/bench.mjs: short string building (+= of small pieces, template strings, join) and charCodeAt scans.
let checksum = 0;
for (let round = 0; round < 400000; round++) {
  let s = "";
  for (let i = 0; i < 16; i++) s += String.fromCharCode(97 + ((i + round) % 26));
  const t = `${s}:${round}`;
  const parts: string[] = [];
  for (let i = 0; i < 8; i++) parts.push(t.slice(i, i + 4));
  const joined = parts.join(",");
  for (let i = 0; i < joined.length; i++) checksum = (checksum * 31 + joined.charCodeAt(i)) | 0;
}
console.log(checksum);
