import { closest, distance } from '../../.vendor/ecosystem/fastest-levenshtein/mod.js';

for (const size of [0, 1, 31, 32, 33, 65, 127]) {
  const s = 'a'.repeat(size);
  console.log(size, distance(s + 'kitten', 'sitting' + s), distance(s, ''));
}
console.log(closest('lith', ['light', 'list', 'lithe', 'lite']));
