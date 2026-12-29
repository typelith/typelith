// The dynamic-`this` probes split out of typedarray-tostring.ts (the generic toString taken as a value and called with foreign receivers, method identity);
// the front end rejects them, so they are their own program, approved in tests/expect-reject.txt.
const unsigned=new Uint8Array([0,127,128,255]),signed=new Int8Array(unsigned.buffer);
const f=unsigned.toString as (this:unknown)=>unknown;
console.log(unsigned.toString(),signed.toString(),unsigned.toString===signed.toString);
console.log(f.call(signed),signed.toString.call(unsigned));
const marker={};let events='';
class JoinReceiver{
 constructor(readonly result:unknown){}
 get join():(this:JoinReceiver,...args:unknown[])=>unknown{
  events+='get ';return function(this:JoinReceiver,...args:unknown[]):unknown{events+='call ';console.log('invoke',this.result===marker,args.length);return this.result;};
 }
}
for(const value of [undefined,null,true,17,'text',marker]){
 events='';const receiver=new JoinReceiver(value);const out=f.call(receiver);console.log('raw',out===value,typeof out,events);
}
const sentinel={};class ThrowGet{get join():unknown{events+='throwget ';throw sentinel;}}
class ThrowCall{join():unknown{throw sentinel;}}
events='';try{f.call(new ThrowGet());}catch(e){console.log('get error',e===sentinel,events);}
try{f.call(new ThrowCall());}catch(e){console.log('call error',e===sentinel);}
for(const value of [null,undefined])try{f.call(value);}catch(e){console.log('nullish',e instanceof TypeError);}
function tag(value:unknown):void{console.log('tag',f.call(value));}
tag(false);tag(7);tag('text');tag(function():void{});tag({});tag([1,2]);
tag(new ArrayBuffer(1));tag(new DataView(new ArrayBuffer(1)));tag(new TypeError('x'));
tag(new Map());tag(new Set());tag(new WeakMap());tag(new WeakSet());tag(Promise.resolve(1));tag(new RegExp("a"));
function fakeMap():unknown{class Map{}return new Map();}
function fakePromise():unknown{class Promise{}return new Promise();}
tag(fakeMap());tag(fakePromise());
class Poison extends Int8Array{override get length():number{throw sentinel;}override get buffer():ArrayBuffer{throw sentinel;}}
console.log('private',f.call(new Poison([255,128,1])));
class SubMap extends Map<number,number>{}
class SubWeak extends WeakMap<object,number>{}
// (subclassing RegExp is a compile error: regular expressions are compiled at compile time)
tag(new SubMap());tag(new SubWeak());
console.log('identity after use',f===signed.toString,unsigned.toString===signed.toString,f===unsigned.toString);
