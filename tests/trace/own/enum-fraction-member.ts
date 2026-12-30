// The value of a numeric enum member has to be a whole number that a double holds exactly.
enum E { A = 0.5, B = 1 }
enum Big { A = 2 ** 60 }
enum Inf { A = 1 / 0 }
console.log(E.A, Big.A, Inf.A);
