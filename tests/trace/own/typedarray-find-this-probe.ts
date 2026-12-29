// The dynamic-`this` probes split out of typedarray-find.ts (methods taken as values and called with a foreign receiver, this-typed callbacks with a thisArg, a bound this);
// the front end rejects them, so they are their own program, approved in tests/expect-reject.txt.
const u = new Uint8Array([0, 128, 255, 3]);
const s = new Int8Array(u.buffer);
const find = u.find, findIndex = u.findIndex, last = u.findLast, lastIndex = u.findLastIndex;
console.log(find.call(s, v => v < 0), findIndex.call(s, v => v < 0), last.call(s, v => v < 0), lastIndex.call(s, v => v < 0));
const context = { marker: 42 };
console.log(last.call(s, function(this: typeof context, value, index, array) {
 console.log('visit', value, index, array === s, array[index], this === context);
 if(index === 3) u[0] = 255;
 return index === 0;
}, context));
console.log(findIndex.call(s, function(...args: [number, number, Uint8Array | Int8Array]) { console.log('args', args.length, args[1], args[2] === s); return true; }));
console.log(find.call(s,function(this:null,value,index,array) { console.log('null',this === null,array === s,index);return true; },null));
function boundFind(this: typeof context, prefix: string, value: number, index: number, array: Uint8Array | Int8Array): boolean { console.log('bound',this === context,prefix,value,index,array === s);return true; }
console.log(lastIndex.call(s,boundFind.bind(context,'prefix'),{}));
