// Unbound Array / String values, direct invocation and call/apply/bind.
const includes = 'abc'.includes;
console.log('string', includes.call(123, '2'), includes.apply('xyz', ['y']), includes.bind('abc', 'b')());
const flat = [[1], [2]].flat;
console.log('flat', flat.call([[3], [4]]).join(','), flat.apply([[5]], []).join(','), flat.bind([[6]])().join(','));
const map = [1].map;
console.log('map', map.call([2, 3], (x: number) => x + 1).join(','));
const push = [1].push;
const numbers = [1];
console.log('push', push.call(numbers, 2, 3), numbers.join(','));
const reduce = [1].reduce;
console.log('reduce', reduce.call([2, 3], (a: unknown, b: number) => (a as number) + b, 4));
const upper = 'abc'['toUpperCase'];
console.log('literal', upper.call('xy'), includes === 'other'.includes, map === [4].map);
console.log('metadata', includes.name, includes.length, map.name, map.length);
const own = {f: includes};
console.log('direct', own.f('object'));
let effects = '';
const receiver = {toString(): string {effects += 'string '; return 'abc';}};
console.log('coerce', includes.call(receiver, 'b'), effects);
effects = '';
const throwing = {toString(): string {effects += 'throw '; throw new Error('conversion');}};
try {includes.call(throwing, 'x');} catch (e) {console.log('hook throw', (e as Error).name, effects);}
for (const recv of [undefined, null]) {
  try {includes.call(recv, 'x');} catch (e) {console.log('string nullish', (e as Error).name);}
  try {flat.call(recv);} catch (e) {console.log('array nullish', (e as Error).name);}
}
try {includes('b');} catch (e) {console.log('string unbound', (e as Error).name);}
try {flat();} catch (e) {console.log('array unbound', (e as Error).name);}
for (const method of ['x'.toString, 'x'.valueOf]) {
  console.log('strict good', method.call('abc'));
  for (const recv of [123, null, undefined, receiver]) {
    try {method.call(recv);} catch (e) {console.log('strict receiver', (e as Error).name);}
  }
}

console.log('reduce apply', reduce.apply([2, 3], [(a: unknown, b: number) => (a as number) + b, 4]));
console.log('reduce bind', reduce.bind([2, 3], (a: unknown, b: number) => (a as number) + b, 4)());
const keys = [1].keys;
const keyIterator = keys.call([3, 4]) as unknown as Iterator<number>;
console.log('keys', keyIterator.next().value);
const values = [1].values;
const arrayIterator = [1][Symbol.iterator];
console.log('iterator identity', values === arrayIterator);
console.log('iterator value', arrayIterator.call([8]).next().value);
const stringIterator = 'a'[Symbol.iterator];
console.log('string iterator', stringIterator.call(123).next().value, stringIterator.name);
const withValue = [1].with;
console.log('with', withValue.call([1, 2], 1, 3).join(','), withValue.name, withValue.length);

effects = '';
const primitiveHook = {toString(): unknown {effects += 'string '; return 123;}};
console.log('primitive hook', includes.call(primitiveHook, '2'), effects);
effects = '';
const fallbackHook = {toString(): unknown {effects += 'string '; return {};},valueOf(): unknown {effects += 'value '; return 123;}};
console.log('fallback hook', includes.call(fallbackHook, '2'), effects);
effects = '';
const invalidHook = {toString(): unknown {effects += 'string '; return {};},valueOf(): unknown {effects += 'value '; return {};}};
try {includes.call(invalidHook, '2');} catch (e) {console.log('invalid hook', (e as Error).name, effects);}
