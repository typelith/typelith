import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { qrCode } from '@lapisui/kit/qr';

// Reader's tables: maximum byte payloads, and the number of check bytes in a block
// until it becomes constant. Infer the block count from the free modules.
const capacity = {
  L: [17,32,53,78,106,134,154,192,230,271,321,367,425,458,520,586,644,718,792,858,929,1003,1091,1171,1273,1367,1465,1528,1628,1732,1840,1952,2068,2188,2303,2431,2563,2699,2809,2953],
  M: [14,26,42,62,84,106,122,152,180,213,251,287,331,362,412,450,504,560,624,666,711,779,857,911,997,1059,1125,1190,1264,1370,1452,1538,1628,1722,1809,1911,1989,2099,2213,2331],
  Q: [11,20,32,46,60,74,86,108,130,151,177,203,241,258,292,322,364,394,442,482,509,565,611,661,715,751,805,868,908,982,1030,1112,1168,1228,1283,1351,1423,1499,1579,1663],
  H: [7,14,24,34,44,58,64,84,98,119,137,155,177,194,220,250,280,310,338,382,403,439,461,511,535,593,625,658,698,742,790,842,898,958,983,1051,1093,1139,1219,1273],
};
const checkBytes = {
  L: [7,10,15,20,26,18,20,24,30,18,20,24,26,30,22,24,28,30,28,28,28,28,30,30,26,28],
  M: [10,16,26,18,24,16,18,22,22,26,30,22,22,24,24,28,28,26,26,26,26],
  Q: [13,22,18,26,18,24,18,22,20,24,28,26,24,20,30,24,28,28,26,30,28,30,30,30,30,28],
  H: [17,28,22,16,22,28,26,26,24,28,24,28,22,24,24,30,28,28,26,28,30,24],
};
const formats = [
  0x5412,0x5125,0x5e7c,0x5b4b,0x45f9,0x40ce,0x4f97,0x4aa0,
  0x77c4,0x72f3,0x7daa,0x789d,0x662f,0x6318,0x6c41,0x6976,
  0x1689,0x13be,0x1ce7,0x19d0,0x0762,0x0255,0x0d0c,0x083b,
  0x355f,0x3068,0x3f31,0x3a06,0x24b4,0x2183,0x2eda,0x2bed,
];
const masks = [
  (x,y) => (x+y)%2, (x,y) => y%2, x => x%3, (x,y) => (x+y)%3,
  (x,y) => (Math.trunc(y/2)+Math.trunc(x/3))%2, (x,y) => (x*y)%6,
  (x,y) => ((x*y)%6)%2 ^ ((x*y)%3)%2, (x,y) => ((x*y)%3 + x+y)%2,
];

function inspect({size: n, dark}, expectedLevel) {
  const version = (n-17)/4, indices = Array.from({length:n}, (_,i) => i);
  const picture = indices.map(y => indices.map(x => +dark(x,y)));
  const a = [0,1,2,3,4,5,7,8].map(x => [x,8]).concat([7,5,4,3,2,1,0].map(y => [8,y]));
  const b = indices.slice(-7).reverse().map(y => [8,y]).concat(indices.slice(-8).map(x => [x,8]));
  const read = coords => coords.reduce((s,[x,y]) => 2*s + picture[y][x], 0);
  assert.equal(read(a), read(b));
  const format = formats.indexOf(read(a)), mask = format & 7;
  assert.equal('MLHQ'[format >> 3], expectedLevel);
  assert.equal(picture[n-8][8], 1);
  const reserved = indices.map(y => indices.map(x => x === 6 || y === 6 ||
    (x < 9 && y < 9) || (x < 9 && y >= n-8) || (x >= n-8 && y < 9)));
  if (version >= 7) {
    const coords = indices.slice(0,18).reverse().map(i => [n-11+i%3, Math.trunc(i/3)]);
    const word = read(coords);
    assert.equal(word, read(coords.map(([x,y]) => [y,x])));
    assert.equal(word >> 12, version);
    let remainder = word;
    for (let i=5; i>=0; i--) if (remainder & (4096 << i)) remainder ^= 0x1f25 << i;
    assert.equal(remainder, 0);
    for (const [x,y] of coords) reserved[y][x] = reserved[x][y] = true;
  }
  // Second alignment centre in each symbol with at least three centres.
  const second = [22,24,26,28,30,32,34,26,26,26,30,30,30,34,28,26,30,28,32,30,34,26,30,26,30,34,30,34,30,24,28,32,26,30];
  const centers = version === 1 ? [] : [6,n-7];
  if (version >= 7) {
    const start = second[version-7], gap = (n-7-start)/Math.floor(version/7);
    for (let i=start; i<n-7; i+=gap) centers.push(i);
  }
  for (const x of centers) for (const y of centers) {
    if ((x < 9 && (y < 9 || y >= n-8)) || (y < 9 && x >= n-8)) continue;
    for (let dy=-2; dy<=2; dy++) for (let dx=-2; dx<=2; dx++) {
      reserved[y+dy][x+dx] = true;
      assert.equal(picture[y+dy][x+dx], +(Math.max(Math.abs(dx),Math.abs(dy)) !== 1));
    }
  }
  const bits = [], columns = indices.filter(i => i !== 6).reverse();
  for (let i=0; i<columns.length; i+=2) {
    for (const y of i%4 ? indices : indices.toReversed()) for (const x of columns.slice(i,i+2)) {
      if (!reserved[y][x]) bits.push(picture[y][x] ^ +(masks[mask](x,y) === 0));
    }
  }
  // Compare with a published picture even if encoders scored its masks differently.
  function remask(target) {
    const rows = picture.map((row,y) => row.map((bit,x) => reserved[y][x] ? bit :
      bit ^ +(masks[mask](x,y) === 0) ^ +(masks[target](x,y) === 0)));
    for (const copy of [a,b]) copy.forEach(([x,y],i) => { rows[y][x] = (formats[(format & ~7)+target] >> (14-i)) & 1; });
    return rows.map(row => row.join('')).join('\n');
  }
  return {version, mask, bits, remask};
}

function decode(code, level) {
  const result = inspect(code, level);
  const {version, bits} = result;
  const dataLength = capacity[level][version-1] + (version < 10 ? 2 : 3);
  const degree = checkBytes[level][version-1] ?? (level === 'M' ? 28 : 30);
  const words = bits.join('').match(/.{8}/g).map(s => parseInt(s,2));
  assert.ok(bits.slice(words.length*8).every(bit => bit === 0));
  const count = (words.length-dataLength)/degree;
  assert.ok(Number.isInteger(count) && count > 0);
  const blocks = Array.from({length:count}, () => []);
  const extra = dataLength % count;
  for (let i=0; i<dataLength; i++) {
    const block = i < dataLength-extra ? i%count : count+i-dataLength;
    blocks[block].push(words[i]);
  }
  const data = blocks.flat().map(byte => byte.toString(2).padStart(8,'0')).join('');
  for (let i=dataLength; i<words.length; i++) blocks[(i-dataLength)%count].push(words[i]);
  for (const block of blocks) for (let power=0; power<degree; power++) {
    let s = 0;
    for (const byte of block) {
      for (let j=0; j<power; j++) s = s >= 128 ? (s*2) ^ 285 : s*2;
      s ^= byte;
    }
    assert.equal(s, 0, 'syndrome at exponent ' + power);
  }
  let pos = 0;
  const take = width => parseInt(data.slice(pos, pos += width), 2);
  const mode = take(4), group = version < 10 ? 0 : version < 27 ? 1 : 2;
  assert.ok([1,2,4].includes(mode));
  let left = take(({1:[10,12,14], 2:[9,11,13], 4:[8,16,16]})[mode][group]), text = '';
  if (mode === 4) text = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(Uint8Array.from({length:left}, () => take(8)));
  if (mode === 1) for (; left>0; left-=3) {
    const digits = Math.min(3,left);
    text += String(take([0,4,7,10][digits])).padStart(digits,'0');
  }
  if (mode === 2) for (; left>0; left-=2) {
    const chars = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:', pair = take(left>1 ? 11 : 6);
    if (left>1) text += chars[Math.trunc(pair/45)];
    text += chars[pair%45];
  }
  assert.ok(pos <= data.length);
  assert.match(data.slice(pos, Math.ceil((pos+4)/8)*8), /^0*$/);
  assert.match(data.slice(Math.ceil((pos+4)/8)*8), /^(?:1110110000010001)*(?:11101100)?$/);
  return {...result, mode, text};
}

test('ISO/IEC 18004 numeric example 01234567, version 1-M', () => {
  const code = qrCode('01234567');
  const result = decode(code, 'M');
  assert.deepEqual([result.version, result.mode, result.text], [1, 1, '01234567']);
  // CHECK BY HAND: expected picture with mask 1 (invert even rows), format 0x5125.
  // Data starts 10 20 0c 56 61 80, then five ec 11 pairs. Parity a5 24 d4 c1 ed 36 c7 87 2c 55.
  // Spaces separate the two-column strips. Mask selection is checked separately below.
  assert.equal(result.remask(1), `
111111101 11 01 01111111
100000100 01 10 01000001
101110101 01 10 01011101
101110100 00 01 01011101
101110100 00 01 01011101
100000101 10 00 01000001
1111111 0101010 1111111
000000000 10 10 00000000
101000110 11 11 00100101
10 00 01 0 11 11 00 00 00 10 00
01 00 11 1 01 11 00 01 00 01 00
10 01 10 0 00 00 01 00 01 10 00
01 11 00 1 00 01 00 01 00 10 11
000000001 11 10 11 10 10 00
111111101 10 11 10 11 10 11
100000100 11 10 11 10 00 01
101110100 01 11 11 11 01 11
101110100 00 00 00 00 01 00
101110101 00 00 01 00 11 11
100000100 10 01 00 01 00 10
111111101 10 00 01 00 11 11
`.trim().replaceAll(' ', ''));
  for (const [x,y] of [[-1,1],[21,0],[0,-1],[0,21]]) assert.equal(code.dark(x,y), false);
});

test('UTF-8 picture from lith-barcode (libqrencode 4.1.1), version 2-L', () => {
  const text = '配对 – 控制台';
  const result = decode(qrCode(text, {errorCorrection:'L'}), 'L');
  assert.deepEqual([result.version, result.mode, result.text], [2, 4, text]);
  // CHECK: format 0x662f (L, mask 4) in the existing text fixture.
  const fixture = new URL('../../../crates/lith-barcode/tests/fixtures/chinese.txt', import.meta.url);
  assert.equal(result.remask(4), readFileSync(fixture, 'utf8').trim());
});

// Independently score rows as strings and include transposed columns. The quiet zone
// extends the first and last light runs for finder detection, never for run lengths.
function score(picture) {
  const rows = picture.split('\n'), n = rows.length;
  const columns = Array.from(rows[0], (_,x) => rows.map(row => row[x]).join(''));
  const dark = picture.replace(/[^1]/g,'').length;
  let value = 10*Math.trunc(Math.abs(100*dark/(n*n) - 50)/5);
  for (let y=1; y<n; y++) for (let x=1; x<n; x++) {
    if (new Set([rows[y][x],rows[y-1][x],rows[y][x-1],rows[y-1][x-1]]).size === 1) value += 3;
  }
  for (const line of rows.concat(columns)) {
    for (const run of line.match(/0+|1+/g)) if (run.length >= 5) value += run.length-2;
    const border = '0'.repeat(n), padded = border + line + border;
    for (const {index,0:run} of padded.matchAll(/1+/g)) {
      const w = run.length, light = '0'.repeat(w), core = run + light + run.repeat(3) + light + run;
      if (padded.startsWith(light.repeat(4) + core + light, index-4*w)) value += 40;
      if (padded.startsWith(light + core + light.repeat(4), index-w)) value += 40;
    }
  }
  return value;
}

for (const level of 'LMQH') {
  test('every version boundary and byte capacity at ' + level, () => {
    const limits = capacity[level], options = {errorCorrection:level};
    for (const [i,limit] of limits.entries()) {
      const text = 'a'.repeat(limit);
      const result = decode(qrCode(text,options),level);
      assert.deepEqual([result.version,result.text], [i+1,text]);
      if (i<39) assert.equal(qrCode(text+'a',options).size, 21 + 4*(i+1));
    }
    assert.throws(() => qrCode('a'.repeat(limits[39]+1),options), {name:'RangeError',message:new RegExp(limits[39]+' bytes')});
  });

  test('all eight masks at ' + level + ' round-trip with minimal penalty', () => {
    const seen = new Set();
    for (let i=0; i<1024 && seen.size<8; i++) {
      const text = i === 0 ? '01234567' : 'id-' + (i*7919).toString(36).repeat(1+i%19);
      const {mask,remask,text:read} = decode(qrCode(text,{errorCorrection:level}),level);
      assert.equal(read,text);
      if (!seen.has(mask)) {
        const scores = masks.map((_,m) => score(remask(m)));
        assert.equal(mask,scores.indexOf(Math.min(...scores)));
        seen.add(mask);
      }
    }
    assert.equal(seen.size,8);
  });
}

test('single segments, byte counts and character count width changes', () => {
  for (const [piece,mode,limits] of [['0',1,[41,552,3283,7089]], ['A',2,[25,335,1990,4296]]]) {
    for (const [i,length] of limits.entries()) {
      const v = [1,9,26,40][i], text = piece.repeat(length);
      const encode = s => qrCode(s,{errorCorrection:'L'});
      const result = decode(encode(text),'L');
      assert.deepEqual([result.version,result.mode,result.text], [v,mode,text]);
      if (v < 40) assert.equal(encode(text+piece).size, 17+4*(v+1));
      else assert.throws(() => encode(text+piece), RangeError);
    }
  }
  for (const text of ['', '001', 'HELLO WORLD', ' $%*+-./:', '123a', '书房 🔎', 'a\0b']) {
    assert.equal(decode(qrCode(text),'M').text,text);
  }
  assert.equal(qrCode('🔎'.repeat(3)+'ab').size,21);
  assert.equal(qrCode('🔎'.repeat(3)+'abc').size,25);
});
