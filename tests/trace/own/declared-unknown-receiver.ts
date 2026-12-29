function receiver(this: unknown): string { return typeof this; }
console.log(receiver.call(1), receiver.apply("s", []), receiver.bind(true)());
console.log(Reflect.apply(receiver, null, []) as string);
console.log([1].map(receiver, { value: 1 })[0]);
