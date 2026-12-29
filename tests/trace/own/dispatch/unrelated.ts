class Parent { static slice = 0; }
class Child extends Parent {}
Child.slice = 1;
const nums = [3, 5, 7];
console.log("hello".slice(1, 3), nums.slice(1, 2)[0]);
