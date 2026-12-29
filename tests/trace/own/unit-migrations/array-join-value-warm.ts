const a=[1,2];const b:unknown[]=['x','y'];const ro:ReadonlyArray<number>=a;
const box:{f:unknown}={f:a.join};
console.log('boundary');
if(box.f===null)box.f=a.join;
const f=box.f as (this:unknown,...args:unknown[])=>string;
const stat=a.join;const literal=ro['join'];const dynamic=(b as unknown as {join:unknown}).join;
console.log('identity',box.f===stat,stat===literal,stat===dynamic,stat.name,stat.length);
console.log('borrow',f.call(a),f.call(b),f.call(b,undefined),f.call(a,':'),f.call(a,null),f.call(a,7));
const bound=f.bind(b,'/');console.log('bound',bound());
let effects='';function extra():number{effects+='extra ';return 4;}
console.log('extra',f.call(a,':',extra()),effects);effects='';
const grow=[1,2];const separator={toString():unknown{effects+='sep ';grow.push(9);return ':';}};
console.log('grow',f.call(grow,separator),JSON.stringify(grow),effects);effects='';
console.log('empty',f.call([],separator),effects);effects='';
const shrink=[1,2,3];const popSep={toString():unknown{effects+='pop ';shrink.pop();return '/';}};
console.log('shrink',f.call(shrink,popSep),JSON.stringify(shrink),effects);effects='';
const raw={toString():unknown{effects+='raw ';return 7;}};console.log('raw',f.call(a,raw),effects);effects='';
const fallback={toString():unknown{effects+='object ';return {};},valueOf():unknown{effects+='valueOf ';return '!';}};
console.log('fallback',f.call(a,fallback),effects);effects='';
const error={tag:1};const throwing={toString():unknown{effects+='throw ';throw error;}};
try{f.call(a,throwing);}catch(e){console.log('separator throw',e===error,effects);}effects='';
for(const receiver of [null,undefined]){try{f.call(receiver,throwing);}catch(e){console.log('receiver throw',(e as Error).name,effects);}}
try{f();}catch(e){console.log('unbound',(e as Error).name);}
let receivers=0,args=0;
function recv(v:unknown):number[]{receivers++;return v as number[];}
function sep():string{args++;return ':';}
for(const value of [null,undefined]){try{recv(value).join(sep());}catch(e){console.log('direct',(e as Error).name,receivers,args);}}
console.log('direct good',recv(a).join(sep()),receivers,args);
let view=[3,4];function rebind():string{view=[8,9];return '-';}console.log('saved',view.join(rebind()),view.join());
let gets=0;const ownFn=function(this:unknown,sep?:unknown):string{return 'own';};
class Own{get join():(this:unknown,sep?:unknown)=>string{gets++;return ownFn;}}
const own=new Own();const ownValue=(own as unknown as {join:unknown}).join as (this:unknown)=>string;
console.log('own',ownValue===ownFn,ownValue.call(own),gets);
console.log('later identity',box.f===a.join,(a as unknown as {join:unknown}).join===f);
