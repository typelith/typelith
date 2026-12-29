let effects=0,receivers=0,args=0;
class C{field=7;get value():number{effects++;return 8;}method():number{return 9;}set only(v:number){effects+=v;}}
function receiver(v:unknown):unknown{receivers++;return v;}
function arg():number{args++;return 1;}
function probe(v:unknown):void{
 try{console.log('getter value',(receiver(v) as C).value);}catch{console.log('getter throw');}
 try{console.log('method value',typeof(receiver(v) as C).method);}catch{console.log('method throw');}
 try{console.log('setter value',(receiver(v) as C).only);}catch{console.log('setter throw');}
 try{console.log('shape value',(receiver(v) as {field:number}).field);}catch{console.log('shape throw');}
 try{console.log('unknown value',(receiver(v) as {missing:unknown}).missing);}catch{console.log('unknown throw');}
 if(v===null||v===undefined){try{console.log('array length',(receiver(v) as unknown[]).length);}catch{console.log('array length throw');}
 try{console.log('string length',(receiver(v) as string).length);}catch{console.log('string length throw');}}
 try{console.log('field value',(receiver(v) as C).field);}catch{console.log('field throw');}
}
probe(null);probe(undefined);probe(new C());console.log('valid length',[1,2].length,'abcd'.length);
class F{get fn(): (x:number)=>number {effects++;return (x:number)=>x+1;}get boom(): (x:number)=>number {effects++;throw 1;}test():void{try{this.boom(arg());}catch{console.log('boom');}}}
const f=new F();console.log(f.fn(arg()));f.test();
console.log('totals',effects,receivers,args);
console.log('primitives',('abc' as unknown as {length:unknown}).length);
