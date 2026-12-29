// Resolving with a native promise: Promise.prototype.then is fixed (Promise cannot be subclassed), the adoption
// still costs the PromiseResolveThenableJob's two extra ticks (the "queued" lines interleave as in V8).
const sentinel=new Error("sentinel");
Promise.resolve().then(()=>console.log("queued 1")).then(()=>console.log("queued 2")).then(()=>console.log("queued 3")).then(()=>console.log("queued 4"));
const fulfilled=Promise.resolve(4),rejected=Promise.reject(sentinel);
rejected.then(undefined,()=>console.log("inner handled"));
new Promise<unknown>(resolve=>resolve(fulfilled)).then(value=>console.log("fulfilled",value));
new Promise<unknown>(resolve=>resolve(rejected)).then(undefined,error=>console.log("rejected",error===sentinel));
let resolveSelf:((value:unknown)=>void)|undefined;
const self=new Promise<unknown>(resolve=>{resolveSelf=resolve;});
resolveSelf!(self);
self.then(undefined,error=>console.log("self",(error as Error).name));
