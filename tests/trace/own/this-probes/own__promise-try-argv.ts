// The dynamic-`this` probes split out of promise-try-argv.ts (callbacks with a `this` parameter, one bound to a receiver);
function callback(this: unknown, ...args: unknown[]): number { console.log("callback", this === undefined, args.length, args[0], args[4], args[7]); return args.length; }
Promise.try(callback).then(value=>console.log("zero",value));
Promise.try(callback,undefined).then(value=>console.log("undefined",value));
Promise.try(callback,1,2,3,4).then(value=>console.log("four",value));
Promise.try(callback,1,2,3,4,5).then(value=>console.log("five",value));
Promise.try(callback,1,2,3,4,5,6,7,8).then(value=>console.log("eight",value));
const receiver = { identity: 1 };
const bound = function(this: unknown,...args:unknown[]):number {console.log("bound",this===receiver,args.length,args[0],args[5]);return 9;}.bind(receiver,"prefix");
Promise.try(bound,1,2,3,4,5).then(value=>console.log("bound result",value));
console.log("after synchronous callbacks");
export {};
