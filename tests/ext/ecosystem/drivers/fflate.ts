import { deflateSync, inflateSync, gzipSync, gunzipSync, zipSync, unzipSync, strToU8, strFromU8 } from '../../.vendor/ecosystem/fflate/index.js';

const data = strToU8('雪🌊'.repeat(64) + 'abc');
const deflated = deflateSync(data);
console.log(deflated.join(','), strFromU8(inflateSync(deflated)));
const gz = gzipSync(data, { mtime: 0 });
console.log(gz.join(','), strFromU8(gunzipSync(gz)));
const zip = zipSync({ 'a.txt': data, 'empty': new Uint8Array(0) }, { mtime: new Date(2020, 0, 1) });
const files = unzipSync(zip);
console.log(zip.length, files.empty.length, strFromU8(files['a.txt']));
