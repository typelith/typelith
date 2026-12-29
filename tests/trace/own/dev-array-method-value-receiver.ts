// @deviation: #17 — Array method values require real arrays; array-likes throw TypeError at the first mismatch.
const includes = [1].includes;
const flat = [[1]].flat;
for (const recv of [{0: 1, length: 1}, 'abc', 123, true]) {
  try {console.log('includes', includes.call(recv, 1));} catch (e) {console.log('includes receiver', (e as Error).name);}
  try {console.log('flat', flat.call(recv).join(','));} catch (e) {console.log('flat receiver', (e as Error).name);}
}
// Erasing T must retain the backing store check on every write.
const push = [1].push as (this: unknown, ...items: unknown[]) => number;
const array = [1];
try {push.call(array, 'bad');} catch (e) {console.log('write', (e as Error).name);}
console.log(array.join(','));
