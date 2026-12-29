// @deviation: R2 — Current Promise.try uses PromiseResolve for normal completion; Node 26 still wraps native promises.
function callback(...args: unknown[]): number { console.log("callback", args.length, args[0], args[4], args[7]); return args.length; }
Promise.try(callback).then(value=>console.log("zero",value));
Promise.try(callback,undefined).then(value=>console.log("undefined",value));
Promise.try(callback,1,2,3,4).then(value=>console.log("four",value));
Promise.try(callback,1,2,3,4,5).then(value=>console.log("five",value));
Promise.try(callback,1,2,3,4,5,6,7,8).then(value=>console.log("eight",value));
function defaults(first: unknown = "default", ...rest: unknown[]): void { console.log("default", first, rest.length); }
Promise.try(defaults);
Promise.try(defaults,undefined,2,3,4,5,6);
const sentinel = new Error("sentinel");
Promise.try((...args: unknown[])=>{console.log("throw",args.length,args[4]);throw sentinel;},0,1,2,3,4).then(undefined,error=>console.log("same error",error===sentinel));
console.log("after synchronous callbacks");

const inner = Promise.resolve(42);
const wrapped = Promise.try(()=>inner);
console.log("wrap",wrapped!==inner);
wrapped.then(value=>console.log("wrapped",value));
