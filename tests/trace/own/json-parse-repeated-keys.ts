// Repeated keys, escaped keys, internal member names and invalid raw spellings.
const row = '{"id":1,"item":2,"name":"é","nullable":null,"0":0,"a\\\"b":3,"a\\\\b":4,"":5,"\\ud800":6}';
let text = '[';
for (let i = 0; i < 40; i++) {
  if (i > 0) text += ',';
  text += row;
}
text += ',{"\\u0069d":1,"id":2}]';
console.log(JSON.stringify(JSON.parse(text)));
for (const bad of ['{"a"b":0}', '{"a\nb":0}', '{"id":}', '{"id', '{"\\u0069d":1,}', '{"item":01}']) {
  try { JSON.parse('[' + row + ',' + bad + ']'); }
  catch (e) { console.log((e as Error).message); }
}
const internalNames = '{"find":1,"set":2,"finish":3,"keys":4,"vals":5,"index":6,"key":7,"hasIndexKeys":8}';
console.log(Object.keys(JSON.parse(internalNames)).join('|'));
console.log(JSON.stringify(JSON.parse(internalNames)));
