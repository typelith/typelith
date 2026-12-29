class C { value = 17; }
function read(this: C): number { return this.value; }
console.log(typeof read);
