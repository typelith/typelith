// instanceof and private brand checks are false for builtin values (strings, arrays, numbers, functions, object literals): preorder numbers of builtin rows fall in no class's range
class A {
  #x = 1;
  static has(o: unknown): boolean {
    return typeof o === "object" && o !== null && #x in o;
  }
}
class B extends A {}
function isA(o: unknown): boolean {
  return o instanceof A;
}
console.log(isA([]), isA("s"), isA(1), isA(() => 1), isA({}), isA(new A()), isA(new B()));
console.log(A.has(new A()), A.has(new B()), A.has({}), A.has([]));
