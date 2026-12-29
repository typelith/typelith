class Named {
  get toString(): () => string {
    return (): string => "named";
  }
}
class Plain {
  toString(): string {
    return "plain";
  }
}
// a toString method is honoured, same as JS
console.log(String(new Plain()), `${new Plain()}`);
// JS: named named
console.log(String(new Named()), `${new Named()}`);
