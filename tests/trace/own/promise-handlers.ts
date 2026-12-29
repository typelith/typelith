const sentinel=new Error('sentinel');
type RawHandlers={then(a?:unknown,b?:unknown):Promise<unknown>;catch(a?:unknown):Promise<unknown>;finally(a?:unknown):Promise<unknown>};
function raw(p:Promise<unknown>):RawHandlers{return p as unknown as RawHandlers;}
class NotCallableHandler {
 valueOf():number {throw new Error('unexpected conversion');}
 toString():string {throw new Error('unexpected conversion');}
}
const handlers:unknown[]=[undefined,null,false,true,0,1,'','x',new NotCallableHandler(),[]];
for(let i=0;i<handlers.length;i++){
 const index=i;
 const handler=handlers[i];
 raw(Promise.resolve(7)).then(handler,handler).then(v=>{console.log('then fulfilled',index,v);});
 raw(Promise.reject(sentinel)).then(handler,handler).then(undefined,e=>{console.log('then rejected',index,e===sentinel);});
 raw(Promise.resolve(8)).catch(handler).then(v=>{console.log('catch fulfilled',index,v);});
 raw(Promise.reject(sentinel)).catch(handler).then(undefined,e=>{console.log('catch rejected',index,e===sentinel);});
 raw(Promise.resolve(9)).finally(handler).then(v=>{console.log('finally fulfilled',index,v);});
 raw(Promise.reject(sentinel)).finally(handler).then(undefined,e=>{console.log('finally rejected',index,e===sentinel);});
}
Promise.resolve(3).finally(()=>{console.log('callable finally');return 99;}).then(v=>{console.log('callable value',v);});
Promise.reject(sentinel).finally(()=>Promise.resolve(8)).then(undefined,e=>{console.log('callable reason',e===sentinel);});
console.log('sync handlers');
