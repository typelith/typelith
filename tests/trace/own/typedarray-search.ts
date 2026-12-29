const buffer=new ArrayBuffer(9),u=new Uint8Array(buffer,2,5),s=new Int8Array(buffer,2,5);u.set([0,127,128,255,0]);
console.log('zero',u.includes(NaN),u.includes(-0),u.indexOf(-0),u.lastIndexOf(-0),Object.is(u.indexOf(-0),-0));
console.log('last arity',u.lastIndexOf(0),u.lastIndexOf(0,undefined));
console.log('borrow signed',s.includes(-1),s.indexOf(-1),s.lastIndexOf(-1),s.lastIndexOf(255));
console.log('borrow unsigned',u.lastIndexOf(255),u.lastIndexOf(-1));
const starts:unknown[]=[NaN,-Infinity,Infinity,-9,-5,-1,-0.5,-0,0,1,4,5,9,4294967296,'1','bad',true,null];
for(const from of starts)console.log('bounds',u.includes(0,from),u.indexOf(0,from),u.lastIndexOf(0,from));
console.log('search types',u.includes('0'),u.indexOf(false),u.lastIndexOf(null),u.includes(undefined));
let seen='';const sentinel=new Error('sentinel');
class SearchNeedle {valueOf():number{seen+='unexpected search ';throw sentinel;}toString():string{throw sentinel;}}
class SearchFrom {valueOf():number{seen+='from ';u[0]=8;return 0;}}
const needle=new SearchNeedle();
console.log('no coerce',u.includes(needle,new SearchFrom()),u.indexOf(needle),u.lastIndexOf(needle),seen);
seen='';console.log('shared writes',u.includes(8,new SearchFrom()),u.indexOf(8,new SearchFrom()),u.lastIndexOf(8,new SearchFrom()),seen);
class ThrowFrom {valueOf():number{seen+='throw ';throw sentinel;}}
seen='';const empty=new Uint8Array(0);
console.log('empty',empty.includes(needle,new ThrowFrom()),empty.indexOf(needle,new ThrowFrom()),empty.lastIndexOf(needle,new ThrowFrom()),seen);
try{u.indexOf(0,new ThrowFrom());}catch(e){console.log('from error',e===sentinel,seen);}
