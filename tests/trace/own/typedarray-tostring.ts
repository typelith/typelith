const unsigned=new Uint8Array([0,127,128,255]),signed=new Int8Array(unsigned.buffer);
console.log(unsigned.toString(),signed.toString());
let events='';const sentinel={};
const encoder=new TextEncoder();
class ObjectJoin extends Uint8Array{
 // @ts-ignore Intentional raw object return tests OrdinaryToPrimitive fallback; no subset diagnostic is bypassed.
 override join():object{events+='join ';return {};}
 valueOf():string{events+='valueOf ';return 'fallback';}
}
events='';console.log('object fallback',new TextDecoder().decode(encoder.encode(new ObjectJoin(0))),events);
class UndefinedJoin extends Int8Array{
 // @ts-ignore Intentional undefined method result; exercise primitive acceptance.
 override join():undefined{events+='join ';return undefined;}
 valueOf():string{throw sentinel;}
}
events='';console.log('undefined result',new TextDecoder().decode(encoder.encode(new UndefinedJoin(0))),events);
class OwnString extends Uint8Array{
 override toString():string{return 'own';}
 // @ts-ignore Intentional getter/method shadow is a TS-only negative case.
 override get join():undefined{throw sentinel;}
}
console.log('override',new TextDecoder().decode(encoder.encode(new OwnString(0))));
let reentryInput:unknown[]=[],reentryCalls=0;
class ReentrantBytes extends Uint8Array{
 override join():string{reentryCalls++;if(reentryCalls>3)return 'guard';return new TextDecoder().decode(encoder.encode(reentryInput));}
}
reentryInput=[new ReentrantBytes(0)];console.log('byte reentry',new TextDecoder().decode(encoder.encode(reentryInput)),reentryCalls);
let throwingInput:unknown[]=[];
class ThrowingBytes extends Int8Array{
 override join():string{encoder.encode(throwingInput);throw sentinel;}
}
throwingInput=[new ThrowingBytes(0)];try{encoder.encode(throwingInput);}catch(e){console.log('byte reentry error',e===sentinel);}
throwingInput[0]=7;console.log('reuse',new TextDecoder().decode(encoder.encode(throwingInput)));
